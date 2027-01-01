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
import { hashKey, useQueryClient } from '@tanstack/react-query'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useMobileRegisteredAgents } from '../session/native-chat/agent-session/use-mobile-registered-agent'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import { hostStatusProbe } from '../transport/connection/host-status-probe-operations'
import { hostConnectionEpoch, readHostStatusReply } from '../query/host-status-query'
import { useClientState } from '../query/host-mutation'
import { defineHostQuery, prefetchHostQuery, useHostQuery } from '../query/host-query'
import { setScreenReadAhead } from '../query/screen-read-ahead'
import { useHostEventRouter } from '../query/host-event-router'
import { hostQueryKey, type HostQueryTarget } from '../query/host-query-key'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { readViewBase } from '../query/host-read-client'
import { automationListRead } from './automation-operations'
import { noteReadTap, PollRefusedError, readAfterTap, useReadTap } from './automation-read-tap'
import {
  automationErrorMessage,
  automationOutcomeUnknownMessage,
  automationUpdateRefusal
} from './automation-error'
import { useRowsWithBots } from './use-automation-bots'
import { automationCatalogStorage } from './automation-catalog-storage'
import type { MobileAutomationRow } from './automation-reply-schema'

export type AutomationCatalog = {
  rows: MobileAutomationRow[]
  capabilities: readonly string[]
  // The connection the rows were read on.
  epoch: string
}

const NO_INPUT = {}
// The paired desktop's list carries its SSH-owned automations too.
const PAIRED_TARGET: HostQueryTarget = { exec: 'local' }
// Server automation events are not relayed to phones yet, so a visible server list polls.
const SERVER_POLL_MS = 15_000

async function readAutomationCatalog(
  client: RpcClient,
  options?: SendRequestOptions
): Promise<AutomationCatalog> {
  const [rows, host] = await Promise.all([
    automationListRead.request(client, {}, options).then(automationListRead.interpret),
    readHostStatusReply(client, options).then(hostStatusProbe.interpret)
  ])
  return {
    rows,
    capabilities: host.accepted ? (host.value.capabilities ?? []) : [],
    epoch: hostConnectionEpoch(readViewBase(client))
  }
}

const automationCatalogQuery = defineHostQuery<typeof NO_INPUT, AutomationCatalog>({
  ...automationCatalogStorage,
  fetch: (client) => readAutomationCatalog(client),
  // Mounts revalidate: events missed while no screen held the router never marked it stale.
  staleTime: 0,
  gcTime: 30 * 60_000,
  // A hidden page only marks the list stale on change events; coming back reads it.
  refetchOnWindowFocus: true,
  signal: { events: ['automationsChanged'] }
})

setScreenReadAhead('automations', (queryClient, host) =>
  prefetchHostQuery(queryClient, automationCatalogQuery, host, PAIRED_TARGET, NO_INPUT)
)

const serverAutomationCatalogQuery = defineHostQuery<typeof NO_INPUT, AutomationCatalog>({
  ...automationCatalogQuery,
  fetch: (client, _target, _input, _previous, { queryKey }) =>
    readAfterTap(client, hashKey(queryKey ?? []), (options) =>
      readAutomationCatalog(client, options)
    ),
  signal: undefined
})

const OUTCOME_UNKNOWN = 'outcome-unknown'
type ActionWarning = { failure: unknown } | typeof OUTCOME_UNKNOWN

export function useAutomationCatalog(
  hostId: string,
  client: RpcClient | null,
  executionHost?: ExecutionHostId,
  /** `tap` changes when the user opens the view; null when the app opened it by itself. */
  { reading = true, tap = '' }: { reading?: boolean; tap?: string | null } = {}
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
  const tapKey = hashKey(queryKey)
  useReadTap(tapKey, server ? tap : null)
  useHostEventRouter(hostId, server ? null : client)
  const catalog = useHostQuery(
    server ? serverAutomationCatalogQuery : automationCatalogQuery,
    { hostId, client },
    queryKey[3],
    NO_INPUT,
    { enabled: !server || reading, refetchInterval: server ? SERVER_POLL_MS : false }
  )
  const rows = useRowsWithBots(
    hostId,
    !server || reading ? client : null,
    catalog.data?.rows ?? NO_ROWS,
    executionHost
  )
  const hasCustomAgent = rows.some((row) => !isTuiAgent(row.automation.agentId))
  useMobileRegisteredAgents(!server || reading ? client : null, reading && hasCustomAgent)
  // What went wrong, kept untranslated so its line follows a language change and its kind is read from the failure.
  const [actionWarning, setActionWarningState] = useState<ActionWarning | null>(null)
  // The automation of the last action; null for one not created yet.
  const [actedOn, setActedOn] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const connected = useClientState(client) === 'connected'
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
    const stopState = client?.onStateChange(() => {
      epoch.current++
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
      if (explicit) {
        noteReadTap(tapKey)
      }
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
    [client, queryClient, queryKey, tapKey, setActionWarning]
  )

  /** Sends a write and hands its answer to `accept`; resolves to why it failed, null once saved or the
   *  screen is gone. */
  async function send<T>(
    action: (port: RpcClient, current: () => boolean) => Promise<T>,
    accept: (value: T) => void
  ): Promise<ActionWarning | null> {
    if (!client) {
      return { failure: new Error('Disconnected') }
    }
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
        return null
      }
      return mounted.current ? OUTCOME_UNKNOWN : null
    } catch (failure) {
      return current() ? { failure } : mounted.current ? OUTCOME_UNKNOWN : null
    } finally {
      // Replaces any list read sent before the write, which would land over the accepted rows.
      void queryClient.refetchQueries({ queryKey, exact: true })
    }
  }

  async function perform<T>(
    automationId: string | null,
    action: (port: RpcClient, current: () => boolean) => Promise<T>,
    accept: (value: T) => void
  ): Promise<void> {
    if (locked.current || !client || client.getState() !== 'connected') {
      return
    }
    locked.current = true
    setBusy(true)
    setActedOn(automationId)
    setActionWarning(null)
    const warning = await send(action, accept)
    locked.current = false
    if (!mounted.current) {
      return
    }
    setBusy(false)
    if (warning) {
      // An unknown outcome may have landed, so only a known failure buzzes.
      if (warning !== OUTCOME_UNKNOWN) {
        triggerError()
      }
      setActionWarning(warning)
    }
  }
  // Reads while disconnected fail fast; the screen already says it is offline.
  // A refused poll leaves the list as it was: its server is asleep until the next tap.
  const readFailure =
    catalog.error &&
    !isHostNotConnectedError(catalog.error) &&
    !(catalog.data && catalog.error instanceof PollRefusedError)
      ? catalog.error
      : null
  const readError = readFailure ? automationErrorMessage(readFailure, t) : null
  // Deleted since: its last action leaves nothing to check or try again.
  const gone =
    actionWarning !== null &&
    actedOn !== null &&
    catalog.data !== undefined &&
    !rows.some((row) => row.automation.id === actedOn)
  const warning = gone ? null : actionWarning
  const actionError =
    warning === null
      ? null
      : warning === OUTCOME_UNKNOWN
        ? automationOutcomeUnknownMessage(t)
        : automationErrorMessage(warning.failure, t)
  const shownFailure =
    warning === null ? readFailure : warning === OUTCOME_UNKNOWN ? null : warning.failure
  const error = actionError ?? readError
  const hostOutdated = automationUpdateRefusal(shownFailure) === 'host'
  return {
    rows,
    setRows,
    capabilities: catalog.data?.capabilities ?? NO_CAPABILITIES,
    loaded: catalog.data !== undefined,
    /** A server's, which may be stopped until something of it is opened. */
    onServer: server,
    error,
    /** The error under an open editor, which outlives the automation it edits. */
    saveError: gone
      ? t('automations.mobile.automationGone', 'This automation no longer exists')
      : error,
    /** The error for one automation's page: not the failed action of another. */
    errorFor: (automationId: string) =>
      automationId === actedOn || hostOutdated ? error : readError,
    /** The shown error is a computer too old for phone automations. */
    hostOutdated,
    setError: setActionWarning,
    busy,
    connected,
    // Bumps on every list read, so run history re-reads alongside it.
    revision: catalog.dataUpdatedAt,
    isCurrentSnapshot: () => {
      const port = latestClient.current
      return (
        mounted.current &&
        port?.getState() === 'connected' &&
        queryClient.getQueryData<AutomationCatalog>(queryKey)?.epoch === hostConnectionEpoch(port)
      )
    },
    refresh,
    send,
    perform
  }
}

const NO_ROWS: MobileAutomationRow[] = []
const NO_CAPABILITIES: readonly string[] = []

/** Opens the automation a link asked for once a list holds it; true once a fresh read lacks it. */
export function useStartOnAutomation(
  catalog: Pick<ReturnType<typeof useAutomationCatalog>, 'loaded' | 'rows' | 'revision'>,
  automationId: string | undefined,
  open: (row: MobileAutomationRow) => void
): boolean {
  // A list from an earlier visit or launch may predate the automation, so only a read since this opened settles it.
  const [openedAt] = useState(() => Date.now())
  const ask = useRef(automationId ? { id: automationId, after: openedAt } : null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    const pending = ask.current
    if (!pending || !catalog.loaded) {
      return
    }
    const found = catalog.rows.find((entry) => entry.automation.id === pending.id)
    if (found || catalog.revision >= pending.after) {
      ask.current = null
      if (found) {
        open(found)
      } else {
        setMissing(true)
      }
    }
  })
  return missing
}
