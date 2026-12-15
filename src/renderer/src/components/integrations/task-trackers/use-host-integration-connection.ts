import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { IntegrationHostWritePin } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { useServerSettingValue } from '../../settings/host-scope/use-host-setting'
import { integrationWriteCapability } from './integration-card-connection'
import type {
  HostIntegrationRead,
  HostIntegrationReadListener
} from './host-integration-connection-bus'
import type {
  HostIntegrationAdapter,
  HostIntegrationConnection
} from './host-integration-connection-types'
import { useHostIntegrationHostKey } from './use-host-integration-host-key'

export type { HostIntegrationAdapter, HostIntegrationConnection }

type HostRead<Status> = HostIntegrationRead<Status>

type ShownRead<Status> = { hostKey: string; read: HostRead<Status> } | null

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
  const [read, setRead] = useState<ShownRead<Status>>(null)
  const latestRead = useRef<ShownRead<Status>>(null)
  const commitRead = (next: ShownRead<Status>): void => {
    latestRead.current = next
    setRead(next)
  }
  const { pairingRevision, connectionEpoch, baseHostKey, hostKey, hostConnected, contactLost } =
    useHostIntegrationHostKey({
      environmentId,
      refreshOnReconnect: adapter.refreshOnReconnect === true,
      currentReadFailed: read?.read.state === 'error'
    })
  const serverName = useScopeServerName(target)
  const hostLabel = serverName ?? getLocalExecutionHostLabel()
  // A paired browser changes its own server as before, so it asks nothing first.
  const gatedEnvironmentId = !adapter.integration || isWebClientLocation() ? null : environmentId
  const writes = useServerSettingValue({
    environmentId: available ? gatedEnvironmentId : null,
    connectionEpoch,
    read: integrationWriteCapability(adapter.integration),
    updateFailedMessage: ''
  })
  // Same fence as the host-setting hook's `generation`: `issued` numbers each status read so only
  // the latest is shown; `visit` drops every answer for a host the card has left.
  const issued = useRef(0)
  const visit = useRef(0)
  const left = useRef(new AbortController())
  const busListener = useRef<HostIntegrationReadListener<Status> | null>(null)
  // Reads and changes of this visit still out; a read never starts beside either.
  const [out, setOut] = useState(0)
  const outNow = useRef(0)
  const track = (delta: number): void => {
    outNow.current += delta
    setOut(outNow.current)
  }
  const readStatus = (fresh = false, supersedesSiblingReads = fresh): Promise<void> => {
    const read = ++issued.current
    const startedVisit = visit.current
    const settle = (next: HostRead<Status>): void => {
      if (startedVisit !== visit.current) {
        return
      }
      track(-1)
      if (read === issued.current) {
        commitRead({ hostKey, read: next })
        adapter.readBus?.publish(baseHostKey, next, supersedesSiblingReads, busListener.current)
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
    options?: {
      shouldReread?: (answer: T) => boolean
      supersedesReads?: boolean | ((answer: T) => boolean)
    }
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
        if (!settled()) {
          return answer
        }
        const explicitSupersedes =
          typeof options?.supersedesReads === 'function'
            ? options.supersedesReads(answer)
            : Boolean(options?.supersedesReads)
        if (options?.shouldReread?.(answer)) {
          await readStatus(true, explicitSupersedes)
          return answer
        }
        const prev = latestRead.current
        const nextStatus =
          prev?.hostKey === hostKey && prev.read.state === 'ready'
            ? after(answer, prev.read.status)
            : null
        const supersedes =
          explicitSupersedes ||
          (prev?.hostKey === hostKey &&
            prev.read.state === 'ready' &&
            nextStatus !== prev.read.status)
        if (supersedes) {
          issued.current += 1
        }
        if (nextStatus !== null) {
          const nextRead: HostRead<Status> = { state: 'ready', status: nextStatus }
          commitRead({ hostKey, read: nextRead })
          adapter.readBus?.publish(baseHostKey, nextRead, supersedes, busListener.current)
        }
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
      // A remount of the same host (React re-running effects) must read again: its first read is dropped.
      opened.current = null
    }
  }, [hostKey, available])
  useEffect(() => {
    if (!available || !adapter.readBus) {
      return
    }
    const listener: HostIntegrationReadListener<Status> = (next, supersedesReads) => {
      if (activeKey.current !== hostKey) {
        return
      }
      if (supersedesReads) {
        issued.current += 1
      }
      commitRead({ hostKey, read: next })
    }
    busListener.current = listener
    const unsubscribe = adapter.readBus.subscribe(baseHostKey, listener)
    return () => {
      if (busListener.current === listener) {
        busListener.current = null
      }
      unsubscribe()
    }
  }, [adapter, available, baseHostKey, hostKey])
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
    !available || shown.state === 'error' || settingsUnreadable || (contactLost && !hostConnected)
  const checking =
    !unreachable &&
    (shown.state === 'loading' ||
      (gatedEnvironmentId !== null && writes.setting.state === 'loading'))
  // This computer (and a paired browser's own server) is changed as before: only another host
  // has to say first that it checks who asks.
  const gated = gatedEnvironmentId !== null
  const acceptsWrites = !gated || (writes.setting.state === 'ready' && writes.setting.value)
  /** The pairing a change may be sent under, or why none is sent. */
  const admit = (): { pin: IntegrationHostWritePin | undefined } | string => {
    if (unreachable) {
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
    hostKey,
    hostLabel,
    serverName,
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
        ? adapter.hostUnreachable(t, hostLabel)
        : null,
    writeBlockedNote:
      gated && writes.setting.state === 'ready' && !writes.setting.value ? unsupportedNote : null,
    rechecking: out > 0,
    recheck: (options) => {
      const busy = outNow.current > 0 && !options?.supersedePending
      if (!available || activeKey.current !== hostKey || busy) {
        return
      }
      writes.retry()
      commitRead(null)
      void readStatus(true)
    },
    connect: async (arg) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return adapter.failedResult(admission)
      }
      return applyChange(adapter.connect(target, arg, admission.pin), adapter.afterConnect, {
        shouldReread: adapter.rereadAfterConnect,
        supersedesReads: (result) => result.ok
      }).catch((error) => adapter.failedResult(errorMessage(error)))
    },
    test: async (arg) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return adapter.failedResult(admission)
      }
      return applyChange(adapter.test(target, arg, admission.pin), (result, status) =>
        adapter.afterTest(result, arg, status)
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
