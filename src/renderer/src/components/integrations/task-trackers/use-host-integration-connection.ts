import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished,
  type IntegrationHostWritePin
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isConnectedRuntimeHostState } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import type { HostOwnedIntegration } from '#shared/settings/host-owned-integrations'
import { errorMessage } from '#shared/errors/error-message'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  useServerSettingValue,
  useSettingsHostLabel
} from '../../settings/host-scope/use-host-setting'
import { hostNameLine, settingsHostSentenceName } from '../../settings/host-scope/SettingsHostBadge'
import { useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  integrationWriteCapability,
  isSameHost,
  predatesWriteList
} from './integration-card-connection'

const LOCAL_HOST_KEY = 'local'

type HostRead<Status> =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; status: Status }

type ShownRead<Status> = { hostKey: string; read: HostRead<Status> } | null

export type HostIntegrationConnection<Status, ConnectArg, ConnectResult, TestArg, DisconnectArg> = {
  /** Changes when the picked host does, not when it reconnects; state made for one host must not outlive it. */
  hostKey: string
  hostLabel: string
  remote: boolean
  status: Status
  checking: boolean
  /** Set when the host gave no answer; this computer's access never stands in for it. */
  unreachableNote: ReactNode
  /** Why access cannot be changed or tested on this host from here, or null when it can. */
  writeBlockedNote: ReactNode
  recheck: (options?: { supersedePending: boolean }) => void
  /** A read or change of this host is out; Re-check is off until it answers. */
  rechecking: boolean
  connect: (arg: ConnectArg) => Promise<ConnectResult>
  test: (arg: TestArg) => Promise<ConnectResult>
  disconnect: (arg: DisconnectArg) => Promise<void>
}

type PinnedCall<Arg, Result> = (
  target: RuntimeClientTarget,
  arg: Arg,
  pin?: IntegrationHostWritePin
) => Promise<Result>

export type HostIntegrationAdapter<
  Status,
  ConnectArg,
  ConnectResult extends { ok: boolean },
  TestArg,
  DisconnectArg
> = {
  integration?: HostOwnedIntegration
  refreshOnReconnect?: boolean
  /** Applies a confirmed change to the app's own copy of its default host's access, then reads it again. */
  afterChange?: (contextKey: string, change: (status: Status) => Status) => void
  notConnected: Status
  readStatus: (
    target: RuntimeClientTarget,
    leaving: AbortSignal,
    fresh?: boolean
  ) => Promise<Status>
  connect: PinnedCall<ConnectArg, ConnectResult>
  test: PinnedCall<TestArg, ConnectResult>
  disconnect: PinnedCall<DisconnectArg, void>
  afterConnect: (result: ConnectResult, status: Status) => Status
  rereadAfterConnect?: (result: ConnectResult) => boolean
  afterTest: (result: ConnectResult, arg: TestArg, status: Status) => Status
  rereadAfterTest?: (result: ConnectResult) => boolean
  afterDisconnect: (arg: DisconnectArg, status: Status) => Status
  rereadAfterDisconnect?: (arg: DisconnectArg, status: Status) => boolean
  failedResult: (error: string) => ConnectResult
  updateHostToChange: (t: Translate, host: string) => string
  hostUnreachable: (t: Translate, host: string) => string
}

/** Integration access on the host the Settings picker names. */
export function useHostIntegrationConnection<
  Status,
  ConnectArg,
  ConnectResult extends { ok: boolean },
  TestArg,
  DisconnectArg
>(
  hostScope: SettingsHostScope,
  adapter: HostIntegrationAdapter<Status, ConnectArg, ConnectResult, TestArg, DisconnectArg>
): HostIntegrationConnection<Status, ConnectArg, ConnectResult, TestArg, DisconnectArg> {
  const t = useTranslate()
  const { target, available } = hostScope
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const readPairingRevision = () =>
    environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  // Include pairing revision in hostKey so a same-id re-pair drops stale rows, closes dialogs, and re-reads.
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    readPairingRevision,
    readPairingRevision
  )
  const connectionEpoch = useRuntimeHostStatusSelector(
    adapter.refreshOnReconnect ? environmentId : null,
    (entry) =>
      entry?.connectionGeneration || entry?.hostContactEpoch
        ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
        : undefined
  )
  const pairingKey = environmentId ? `${environmentId}@${pairingRevision ?? ''}` : LOCAL_HOST_KEY
  const hostKey = connectionEpoch ? `${pairingKey}/${connectionEpoch}` : pairingKey
  const savedLabel = useSettingsHostLabel(target)
  // Until the saved servers have loaded, this server has no name to show.
  const unnamed = useSavedHostName(environmentId) === undefined && environmentId !== null
  const hostLabel = unnamed ? settingsHostSentenceName(null, t) : savedLabel
  const hostConnected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : true
  )
  // Losing contact hides the previous answer before a reconnect can replace it.
  const [contact, setContact] = useState({ hostKey, connected: hostConnected, lost: false })
  if (contact.hostKey !== hostKey) {
    setContact({ hostKey, connected: hostConnected, lost: false })
  } else if (contact.connected !== hostConnected) {
    setContact({ hostKey, connected: hostConnected, lost: !hostConnected })
  }
  // A paired browser changes its own server as before, so it asks nothing first.
  const gatedEnvironmentId = !adapter.integration || isWebClientLocation() ? null : environmentId
  const writes = useServerSettingValue({
    environmentId: available ? gatedEnvironmentId : null,
    connectionEpoch,
    read: integrationWriteCapability(adapter.integration),
    updateFailedMessage: ''
  })
  // The default server took keys from here before it could list its writes, and still does.
  const isDefault = (settings: Parameters<typeof defaultScopeHost>[0]): boolean =>
    isSameHost(defaultScopeHost(settings), target)
  const defaultEnvironmentId = useAppStoreKey('settings', isDefault) ? environmentId : null
  const isOldDefault = useRuntimeHostStatusSelector(defaultEnvironmentId, (entry) =>
    predatesWriteList(adapter.integration, entry?.status?.appVersion)
  )
  const [read, setRead] = useState<ShownRead<Status>>(null)
  // Same fence as the host-setting hook's `generation`: `issued` numbers each status read so only
  // the latest is shown; `visit` drops every answer for a host the card has left.
  const issued = useRef(0)
  const visit = useRef(0)
  const left = useRef(new AbortController())
  // Reads and changes of this visit still out; a read never starts beside either.
  const [out, setOut] = useState(0)
  const outNow = useRef(0)
  const track = (delta: number): void => {
    outNow.current += delta
    setOut(outNow.current)
  }
  const readStatus = (fresh = false): Promise<void> => {
    const read = ++issued.current
    const startedVisit = visit.current
    const settle = (next: HostRead<Status>): void => {
      if (startedVisit !== visit.current) {
        return
      }
      track(-1)
      if (read === issued.current) {
        setRead({ hostKey, read: next })
      }
    }
    track(1)
    return adapter.readStatus(target, left.current.signal, fresh).then(
      (status) => settle({ state: 'ready', status }),
      () => settle({ state: 'error' })
    )
  }
  /** Shows a change's own answer, in the order answers arrive, while the card is still on its host. */
  const applyChange = async <T>(
    change: Promise<T>,
    after: (answer: T, status: Status) => Status,
    options?: { shouldReread?: (answer: T) => boolean; supersedesReads?: boolean }
  ): Promise<T> => {
    const startedVisit = visit.current
    track(1)
    const settled = (): boolean => {
      const current = startedVisit === visit.current
      if (current) {
        track(-1)
      }
      return current
    }
    return change.then(
      async (answer) => {
        const samePairing = readPairingRevision() === pairingRevision
        if (samePairing && isDefault(useAppStore.getState().settings)) {
          const contextKey = getEnvironmentRuntimeContextKey(environmentId)
          adapter.afterChange?.(contextKey, (status) => after(answer, status))
        }
        if (!settled()) {
          return answer
        }
        if (options?.shouldReread?.(answer)) {
          await readStatus(true)
          return answer
        }
        if (options?.supersedesReads) {
          issued.current += 1
        }
        setRead((prev) =>
          prev?.hostKey === hostKey && prev.read.state === 'ready'
            ? { hostKey, read: { state: 'ready', status: after(answer, prev.read.status) } }
            : prev
        )
        return answer
      },
      (error) => {
        settled()
        throw error
      }
    )
  }

  // Read once per host shown; afterwards only Re-check reads again.
  const opened = useRef<string | null>(null)
  const activeKey = useRef<string | null>(null)
  useLayoutEffect(() => {
    activeKey.current = available ? hostKey : null
    const leaving = new AbortController()
    left.current = leaving
    outNow.current = 0
    setOut(0)
    // Leaving the host (or the page) drops every answer still on its way: no update, no re-read.
    return () => {
      activeKey.current = null
      visit.current += 1
      leaving.abort()
      // Access can change while the host is not shown, so a return starts from nothing.
      setRead(null)
      // A remount of the same host (React re-running effects) must read again: its first read is dropped.
      opened.current = null
    }
  }, [hostKey, available])
  useEffect(() => {
    if (available && opened.current !== hostKey) {
      opened.current = hostKey
      readStatus()
    }
    if (!available) {
      opened.current = null
    }
  })

  const shown: HostRead<Status> = read?.hostKey === hostKey ? read.read : { state: 'loading' }
  const unsupportedNote = adapter.updateHostToChange(t, hostLabel)
  const settingsUnreadable = gatedEnvironmentId !== null && writes.setting.state === 'error'
  const unreachable =
    !available || shown.state === 'error' || settingsUnreadable || (contact.lost && !hostConnected)
  const writesPending =
    gatedEnvironmentId !== null && (unnamed || writes.setting.state === 'loading')
  const checking = !unreachable && (shown.state === 'loading' || writesPending)
  // This computer (and a paired browser's own server) is changed as before: only another host
  // has to say first that it checks who asks.
  const gated = gatedEnvironmentId !== null
  const acceptsWrites =
    !gated || (writes.setting.state === 'ready' && (writes.setting.value || isOldDefault))
  /** The pairing a change may be sent under, or why none is sent. */
  const admit = (): { pin: IntegrationHostWritePin | undefined } | string => {
    if (unreachable || writesPending) {
      return t(
        'automations.hostUnreachable',
        "Couldn't reach {{host}}. Try again once it's back.",
        { host: hostLabel }
      )
    }
    if (!acceptsWrites) {
      return unsupportedNote
    }
    return {
      pin: environmentId ? { expectedEnvironmentPairingRevision: pairingRevision } : undefined
    }
  }
  return {
    hostKey: pairingKey,
    hostLabel,
    remote: environmentId !== null,
    // Nothing of the host is shown, or testable, until it has said whether it takes changes.
    status:
      shown.state === 'ready' && !checking && !unreachable ? shown.status : adapter.notConnected,
    checking,
    unreachableNote: !available
      ? t(
          'auto.components.settings.SettingsHostScopePicker.unavailableNotice',
          'This server is no longer saved, so nothing can be shown for it. Choose another host at the top of Settings.'
        )
      : unreachable
        ? hostNameLine(({ host }) => adapter.hostUnreachable(t, host), hostLabel, !environmentId)
        : null,
    writeBlockedNote:
      writes.setting.state === 'ready' && !acceptsWrites
        ? hostNameLine(({ host }) => adapter.updateHostToChange(t, host), hostLabel)
        : null,
    rechecking: out > 0,
    recheck: (options) => {
      const busy = outNow.current > 0 && !options?.supersedePending
      if (!available || activeKey.current !== hostKey || busy) {
        return
      }
      writes.retry()
      setRead(null)
      void readStatus(true)
    },
    connect: async (arg) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return adapter.failedResult(admission)
      }
      return applyChange(adapter.connect(target, arg, admission.pin), adapter.afterConnect, {
        shouldReread: adapter.rereadAfterConnect
      }).catch((error) => adapter.failedResult(errorMessage(error)))
    },
    test: async (arg) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return adapter.failedResult(admission)
      }
      return applyChange(
        adapter.test(target, arg, admission.pin),
        (result, status) => adapter.afterTest(result, arg, status),
        { shouldReread: adapter.rereadAfterTest }
      ).catch((error) => adapter.failedResult(errorMessage(error)))
    },
    disconnect: async (arg) => {
      const admission = admit()
      if (typeof admission === 'string') {
        throw new Error(admission)
      }
      const needsReread =
        shown.state === 'ready' && adapter.rereadAfterDisconnect?.(arg, shown.status) === true
      await applyChange(
        adapter.disconnect(target, arg, admission.pin),
        (_, status) => adapter.afterDisconnect(arg, status),
        { shouldReread: needsReread ? () => true : undefined, supersedesReads: true }
      )
    }
  }
}
