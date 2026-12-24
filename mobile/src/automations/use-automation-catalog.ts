import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  hostStatusProbe,
  readProbedHostStatus
} from '../transport/connection/host-status-probe-operations'
import { hostConnectionEpoch, readHostStatusReply } from '../query/host-status-query'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import { useHostEventRouter } from '../query/host-event-router'
import { hostQueryKey, type HostQueryTarget } from '../query/host-query-key'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { readViewBase } from '../query/host-read-client'
import { automationListRead } from './automation-operations'
import {
  automationErrorMessage,
  automationOutcomeUnknownMessage,
  automationUpdateRefusal
} from './automation-error'
import type { MobileAutomationRow } from './automation-reply-schema'
import {
  assertScheduleSpreadAuthorityCurrent,
  assertScheduleSpreadWriteHostCurrent,
  AutomationScheduleSpreadUpdateRequiredError,
  captureScheduleSpreadAuthority
} from './automation-schedule-spread-gate'

type AutomationCatalog = {
  rows: MobileAutomationRow[]
  capabilities: readonly string[]
  // The runtime the capability snapshot was read from; a relayed server can restart
  // without this connection's epoch changing, so gated writes re-read its status.
  runtimeId?: string
  // The connection the rows were read on.
  epoch: string
}

const NO_INPUT = {}
// The paired desktop's list carries its SSH-owned automations too.
const PAIRED_TARGET: HostQueryTarget = { exec: 'local' }
// Server automation events are not relayed to phones yet (D16), so a visible server list polls.
const SERVER_POLL_MS = 15_000

async function readAutomationCatalog(client: RpcClient): Promise<AutomationCatalog> {
  const epoch = hostConnectionEpoch(readViewBase(client))
  const [rows, hostReply] = await Promise.all([
    automationListRead.request(client, {}).then(automationListRead.interpret),
    readHostStatusReply(client).then((reply) => ({
      reply,
      host: hostStatusProbe.interpret(reply)
    }))
  ])
  const host = hostReply.host
  return {
    rows,
    capabilities: host.accepted ? (host.value.capabilities ?? []) : [],
    runtimeId: host.accepted
      ? (host.value.runtimeId ?? hostReply.reply._meta?.runtimeId)
      : undefined,
    epoch
  }
}

const automationCatalogQuery = defineHostQuery<typeof NO_INPUT, AutomationCatalog>({
  family: 'automation.list',
  fetch: (client) => readAutomationCatalog(client),
  // Mounts revalidate: events missed while no screen held the router never marked it stale.
  staleTime: 0,
  gcTime: 30 * 60_000,
  // A hidden page only marks the list stale on change events; coming back reads it.
  refetchOnWindowFocus: true,
  signal: { events: ['automationsChanged'] }
})

const serverAutomationCatalogQuery = defineHostQuery<typeof NO_INPUT, AutomationCatalog>({
  ...automationCatalogQuery,
  signal: undefined
})

const OUTCOME_UNKNOWN = 'outcome-unknown'
type ActionWarning = { failure: unknown } | typeof OUTCOME_UNKNOWN

export function useAutomationCatalog(
  hostId: string,
  client: RpcClient | null,
  executionHost?: ExecutionHostId
) {
  const queryClient = useQueryClient()
  const t = useMobileTranslation()
  const server = executionHost !== undefined
  const queryKey = useMemo(
    () =>
      hostQueryKey(
        hostId,
        automationCatalogQuery.family,
        executionHost ? { exec: executionHost } : PAIRED_TARGET,
        NO_INPUT
      ),
    [hostId, executionHost]
  )
  useHostEventRouter(hostId, server ? null : client)
  const catalog = useHostQuery(
    server ? serverAutomationCatalogQuery : automationCatalogQuery,
    { hostId, client },
    queryKey[3],
    NO_INPUT,
    { refetchInterval: server ? SERVER_POLL_MS : false }
  )
  // What went wrong, kept untranslated so its line follows a language change and its kind is read from the failure.
  const [actionWarning, setActionWarningState] = useState<ActionWarning | null>(null)
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(client?.getState() === 'connected')
  const latestClient = useRef(client)
  useLayoutEffect(() => {
    latestClient.current = client
  }, [client])
  const epoch = useRef(0)
  const warningAuthority = useRef(0)
  const setActionWarning = useCallback((value: ActionWarning | null) => {
    warningAuthority.current++
    setActionWarningState(value)
  }, [])
  const locked = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    setConnected(client?.getState() === 'connected')
    const stopState = client?.onStateChange(() => {
      epoch.current++
      setConnected(client.getState() === 'connected')
    })
    return () => {
      mounted.current = false
      epoch.current++
      stopState?.()
    }
  }, [client])

  // A local patch keeps the read time, so it does not count as a new read (revision).
  const setRows = useCallback(
    (update: SetStateAction<MobileAutomationRow[]>) => {
      const updatedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt
      queryClient.setQueryData<AutomationCatalog>(
        queryKey,
        (held) =>
          held && {
            ...held,
            rows: typeof update === 'function' ? update(held.rows) : update
          },
        { updatedAt }
      )
    },
    [queryClient, queryKey]
  )

  // An explicit refresh clears the action warning it was asked under once a fresh list lands.
  const refresh = useCallback(
    async (explicit = false): Promise<void> => {
      if (!client || client.getState() !== 'connected') {
        return
      }
      const warning = warningAuthority.current
      const startedAt = Date.now()
      await queryClient.refetchQueries({ queryKey, exact: true })
      const read = queryClient.getQueryState(queryKey)
      if (
        explicit &&
        mounted.current &&
        warning === warningAuthority.current &&
        read?.status === 'success' &&
        read.dataUpdatedAt >= startedAt
      ) {
        setActionWarning(null)
      }
    },
    [client, queryClient, queryKey, setActionWarning]
  )

  async function perform<T>(
    action: (port: RpcClient, current: () => boolean) => Promise<T>,
    accept: (value: T) => void
  ): Promise<void> {
    if (locked.current || !client || client.getState() !== 'connected') {
      return
    }
    locked.current = true
    setBusy(true)
    setActionWarning(null)
    const at = epoch.current
    const generation = client.getGeneration?.()
    const current = () =>
      mounted.current &&
      latestClient.current === client &&
      at === epoch.current &&
      generation === client.getGeneration?.()
    try {
      const value = await action(client, current)
      if (current()) {
        accept(value)
      } else if (mounted.current) {
        setActionWarning(OUTCOME_UNKNOWN)
      }
    } catch (failure) {
      if (mounted.current) {
        // An unknown outcome may have landed, so only a known failure buzzes.
        if (current()) {
          triggerError()
        }
        setActionWarning(
          current() || failure instanceof AutomationScheduleSpreadUpdateRequiredError
            ? { failure }
            : OUTCOME_UNKNOWN
        )
      }
    } finally {
      locked.current = false
      // Replaces any list read sent before the write, which would land over the accepted rows.
      void queryClient.refetchQueries({ queryKey, exact: true })
      if (mounted.current) {
        setBusy(false)
      }
    }
  }
  // Reads while disconnected fail fast; the screen already says it is offline.
  const readFailure =
    catalog.error && !isHostNotConnectedError(catalog.error) ? catalog.error : null
  const readError = readFailure ? automationErrorMessage(readFailure, t) : null
  const actionError =
    actionWarning === null
      ? null
      : actionWarning === OUTCOME_UNKNOWN
        ? automationOutcomeUnknownMessage(t)
        : automationErrorMessage(actionWarning.failure, t)
  const shownFailure =
    actionWarning === null
      ? readFailure
      : actionWarning === OUTCOME_UNKNOWN
        ? null
        : actionWarning.failure
  return {
    rows: catalog.data?.rows ?? NO_ROWS,
    setRows,
    capabilities: catalog.data?.capabilities ?? NO_CAPABILITIES,
    loaded: catalog.data !== undefined,
    error: actionError ?? readError,
    /** The shown error is a computer too old for phone automations. */
    hostOutdated: automationUpdateRefusal(shownFailure) === 'host',
    setError: setActionWarning,
    busy,
    connected,
    // Bumps on every list read, so run history re-reads alongside it.
    revision: catalog.dataUpdatedAt,
    snapshotGuard: {
      isCurrentSnapshot: () => {
        const port = latestClient.current
        const current = queryClient.getQueryData<AutomationCatalog>(queryKey)
        return (
          mounted.current &&
          port?.getState() === 'connected' &&
          current?.capabilities === catalog.data?.capabilities &&
          current?.runtimeId === catalog.data?.runtimeId &&
          current?.epoch === hostConnectionEpoch(port)
        )
      },
      // A gated write re-reads status on its route: a relayed server's restart leaves the
      // paired connection's epoch unchanged, so the snapshot alone cannot bind the write.
      assertSnapshotHostCurrent: async (client: RpcClient, needsOptOut: boolean): Promise<void> => {
        if (!needsOptOut) {
          return
        }
        const authority = captureScheduleSpreadAuthority(client, latestClient, epoch)
        const snapshot = queryClient.getQueryData<AutomationCatalog>(queryKey)
        const reply = await readHostStatusReply(client)
        // A migration during the read must not let an old-session answer admit a write on the new one.
        assertScheduleSpreadAuthorityCurrent(client, latestClient, epoch, authority)
        const status = readProbedHostStatus(reply)?.status ?? null
        assertScheduleSpreadWriteHostCurrent(
          snapshot?.runtimeId,
          status
            ? {
                runtimeId: status.runtimeId ?? reply._meta?.runtimeId,
                capabilities: status.capabilities ?? []
              }
            : null
        )
      }
    },
    refresh,
    perform
  }
}

const NO_ROWS: MobileAutomationRow[] = []
const NO_CAPABILITIES: readonly string[] = []

/** Opens the automation a link asked for once a list holds it; a fresh read without it drops the ask. */
export function useStartOnAutomation(
  catalog: Pick<ReturnType<typeof useAutomationCatalog>, 'loaded' | 'rows' | 'revision'>,
  automationId: string | undefined,
  open: (row: MobileAutomationRow) => void
): void {
  // A cached list from an earlier visit may predate the automation, so only a newer read settles it.
  const ask = useRef(automationId ? { id: automationId, after: catalog.revision } : null)
  useEffect(() => {
    const pending = ask.current
    if (!pending || !catalog.loaded) {
      return
    }
    const found = catalog.rows.find((entry) => entry.automation.id === pending.id)
    if (found || catalog.revision > pending.after) {
      ask.current = null
      if (found) {
        open(found)
      }
    }
  })
}
