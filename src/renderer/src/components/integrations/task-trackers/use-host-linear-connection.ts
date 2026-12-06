import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearConnectResult } from '@/runtime/linear/runtime-linear-client'
import {
  type LinearHostWritePin,
  linearConnectForTarget,
  linearDisconnectForTarget,
  linearHostWritePin,
  linearStatusOfHost,
  linearTestConnectionForTarget
} from '@/runtime/linear/runtime-linear-account-client'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  looksLikeAuthError,
  withoutLinearAccountWorkspaces
} from '@/store/slices/linear/linear-cache'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { hostAcceptsIntegrationWrite } from '../../../../../shared/settings/host-owned-integrations'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import { linearStatusWithAccess } from './linear-card-connection'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import {
  useServerSettingValue,
  type HostSettingsReply
} from '../../settings/host-scope/use-host-setting'

const NOT_CONNECTED: LinearConnectionStatus = { connected: false, viewer: null }
const LOCAL_HOST_KEY = 'local'

function readLinearWrites(settings: HostSettingsReply): boolean {
  return hostAcceptsIntegrationWrite(settings, 'linear')
}

type HostRead =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; status: LinearConnectionStatus }

type ShownRead = { hostKey: string; read: HostRead } | null

export type HostLinearConnection = {
  /** Changes when the picked host does; state made for one host must not outlive it. */
  hostKey: string
  hostLabel: string
  /** The saved server's name, for the scope row; null for this computer. */
  serverName: string | null
  remote: boolean
  status: LinearConnectionStatus
  checking: boolean
  /** Set when the host gave no answer; this computer's Linear access never stands in for it. */
  unreachableNote: string | null
  /** Why Linear access cannot be changed or tested on this host from here, or null when it can. */
  writeBlockedNote: string | null
  recheck: () => void
  /** A read or change of this host is out; Re-check is off until it answers. */
  rechecking: boolean
  connect: (apiKey: string) => Promise<LinearConnectResult>
  test: (workspaceId: string) => Promise<LinearConnectResult>
  disconnect: (workspaceId: string) => Promise<void>
}

/** Linear access on the host the Settings picker names. */
export function useHostLinearConnection(hostScope: SettingsHostScope): HostLinearConnection {
  const t = useTranslate()
  const { target, available } = hostScope
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const hostKey = environmentId ?? LOCAL_HOST_KEY
  const serverName = useScopeServerName(target)
  const hostLabel = serverName ?? getLocalExecutionHostLabel()
  const hostConnected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : true
  )
  // Contact lost while the card is open shows as unavailable; nothing is re-read by itself.
  const [contact, setContact] = useState({ hostKey, connected: hostConnected, lost: false })
  if (contact.hostKey !== hostKey) {
    setContact({ hostKey, connected: hostConnected, lost: false })
  } else if (contact.connected !== hostConnected) {
    setContact({ hostKey, connected: hostConnected, lost: !hostConnected })
  }
  // A paired browser changes its own server as before, so it asks nothing first.
  const gatedEnvironmentId = isWebClientLocation() ? null : environmentId
  const writes = useServerSettingValue({
    environmentId: available ? gatedEnvironmentId : null,
    read: readLinearWrites,
    updateFailedMessage: ''
  })
  const [read, setRead] = useState<ShownRead>(null)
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
  const readStatus = (): void => {
    const read = ++issued.current
    const startedVisit = visit.current
    const settle = (next: HostRead): void => {
      if (startedVisit !== visit.current) {
        return
      }
      track(-1)
      if (read === issued.current) {
        setRead({ hostKey, read: next })
      }
    }
    track(1)
    void linearStatusOfHost(target, left.current.signal).then(
      (status) => settle({ state: 'ready', status }),
      () => settle({ state: 'error' })
    )
  }
  /** Shows a change's own answer, in the order answers arrive, while the card is still on its host. */
  const applyChange = async <T>(
    change: Promise<T>,
    after: (answer: T, status: LinearConnectionStatus) => LinearConnectionStatus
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
      (answer) => {
        if (settled()) {
          setRead((prev) =>
            prev?.hostKey === hostKey && prev.read.state === 'ready'
              ? { hostKey, read: { state: 'ready', status: after(answer, prev.read.status) } }
              : prev
          )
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
  useLayoutEffect(() => {
    const leaving = new AbortController()
    left.current = leaving
    outNow.current = 0
    setOut(0)
    // Leaving the host (or the page) drops every answer still on its way: no update, no re-read.
    return () => {
      visit.current += 1
      leaving.abort()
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

  const shown: HostRead = read?.hostKey === hostKey ? read.read : { state: 'loading' }
  const unsupportedNote = t(
    'components.integrations.linear.updateHostToChange',
    'Update Orca on {{host}} to change its Linear access from here.',
    { host: hostLabel }
  )
  const settingsUnreadable = gatedEnvironmentId !== null && writes.setting.state === 'error'
  const unreachable =
    !available || shown.state === 'error' || settingsUnreadable || (contact.lost && !hostConnected)
  const checking =
    !unreachable &&
    (shown.state === 'loading' ||
      (gatedEnvironmentId !== null && writes.setting.state === 'loading'))
  // This computer (and a paired browser's own server) is changed as before: only another host
  // has to say first that it checks who asks.
  const gated = gatedEnvironmentId !== null
  const acceptsWrites = !gated || (writes.setting.state === 'ready' && writes.setting.value)
  /** The pairing a change may be sent under, or why none is sent. */
  const admit = (): { pin: LinearHostWritePin | undefined } | string => {
    if (unreachable) {
      return t(
        'automations.hostUnreachable',
        "Couldn't reach {{host}}. Try again once it's back.",
        {
          host: hostLabel
        }
      )
    }
    if (!acceptsWrites) {
      return unsupportedNote
    }
    return { pin: environmentId ? linearHostWritePin(environmentId) : undefined }
  }
  return {
    hostKey,
    hostLabel,
    serverName,
    remote: environmentId !== null,
    // Nothing of the host is shown, or testable, until it has said whether it takes changes.
    status: shown.state === 'ready' && !checking ? shown.status : NOT_CONNECTED,
    checking,
    unreachableNote: !available
      ? t(
          'auto.components.settings.SettingsHostScopePicker.unavailableNotice',
          'This server is no longer saved, so nothing can be shown for it. Choose another host at the top of Settings.'
        )
      : unreachable
        ? t(
            'components.integrations.linear.hostUnreachable',
            "Couldn't read Linear access from {{host}}. Nothing from this computer is shown in its place.",
            { host: hostLabel }
          )
        : null,
    writeBlockedNote:
      gated && writes.setting.state === 'ready' && !writes.setting.value ? unsupportedNote : null,
    rechecking: out > 0,
    recheck: () => {
      // One request at a time: more clicks on a slow host would only queue more of the same read.
      if (!available || outNow.current > 0) {
        return
      }
      writes.retry()
      setRead(null)
      readStatus()
    },
    connect: async (apiKey) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return { ok: false, error: admission }
      }
      return applyChange(linearConnectForTarget(target, apiKey, admission.pin), (result, status) =>
        result.ok ? linearStatusWithAccess(status, result) : status
      ).catch((error) => ({ ok: false, error: errorMessage(error) }))
    },
    test: async (workspaceId) => {
      // A test can replace or drop the stored key, so it is admitted like a change.
      const admission = admit()
      if (typeof admission === 'string') {
        return { ok: false, error: admission }
      }
      // A passing test can re-file the key under another workspace; a key the provider refuses
      // is dropped. Other failures change nothing on the host.
      return applyChange(
        linearTestConnectionForTarget(target, workspaceId, admission.pin),
        (result, status) =>
          result.ok
            ? linearStatusWithAccess(
                // A legacy entry is re-filed under its real workspace id; the old row is gone.
                result.workspace && result.workspace.id !== workspaceId
                  ? withoutLinearAccountWorkspaces(status, [workspaceId])
                  : status,
                result
              )
            : looksLikeAuthError(result.error)
              ? withoutLinearAccountWorkspaces(status, [workspaceId])
              : status
      ).catch((error) => ({ ok: false, error: errorMessage(error) }))
    },
    disconnect: async (workspaceId) => {
      const admission = admit()
      if (typeof admission === 'string') {
        throw new Error(admission)
      }
      await applyChange(
        linearDisconnectForTarget(target, workspaceId, admission.pin),
        (_, status) => withoutLinearAccountWorkspaces(status, [workspaceId])
      )
    }
  }
}
