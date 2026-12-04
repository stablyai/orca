import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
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
import { looksLikeAuthError } from '@/store/slices/linear/linear-cache'
import { isIntegrationCredentialDecryptionError } from '../../../../../shared/secure-storage/integration-credential-errors'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { hostAcceptsIntegrationWrite } from '../../../../../shared/settings/host-owned-integrations'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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

/** Request order for one card: `issued` numbers each status read, `visit` the host being shown. */
type HostRequestOrder = {
  issued: MutableRefObject<number>
  visit: MutableRefObject<number>
  /** Aborted on leaving the host, so a read not yet sent to it never is. */
  left: MutableRefObject<AbortController>
  /** Reads of this visit still out, and whether contact returned while one was. */
  pending: MutableRefObject<{ count: number; contactReturned: boolean }>
}

// Same fence as the host-setting hook's `generation`: only the latest-issued read is shown, and
// an answer for a host the card has left is dropped.
function readHostStatus(
  target: RuntimeClientTarget,
  hostKey: string,
  order: HostRequestOrder,
  show: (read: ShownRead) => void
): Promise<void> {
  const issued = ++order.issued.current
  const visit = order.visit.current
  const pending = order.pending.current
  pending.count += 1
  const settle = (read: HostRead): void => {
    if (visit !== order.visit.current) {
      return
    }
    pending.count -= 1
    if (read.state === 'error' && pending.contactReturned && pending.count === 0) {
      // This read went out before contact returned, so its failure says nothing about the host now.
      pending.contactReturned = false
      void readHostStatus(target, hostKey, order, show)
      return
    }
    if (issued === order.issued.current) {
      show({ hostKey, read })
    }
  }
  return linearStatusOfHost(target, order.left.current.signal).then(
    (status) => settle({ state: 'ready', status }),
    () => settle({ state: 'error' })
  )
}

export type HostLinearConnection = {
  /** Changes when the picked host does; state made for one host must not outlive it. */
  hostKey: string
  hostLabel: string
  remote: boolean
  status: LinearConnectionStatus
  checking: boolean
  /** Set when the host gave no answer; this computer's Linear access never stands in for it. */
  unreachableNote: string | null
  /** Why Linear access cannot be changed or tested on this host from here, or null when it can. */
  writeBlockedNote: string | null
  recheck: () => void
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
  const hostLabel = useScopeServerName(target) ?? getLocalExecutionHostLabel()
  const hostConnected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : true
  )
  // Regained contact re-reads; contact lost while the card is open needs no read to show as unavailable.
  const [contact, setContact] = useState({
    hostKey,
    connected: hostConnected,
    regained: 0,
    lost: false
  })
  if (contact.hostKey !== hostKey) {
    setContact({ hostKey, connected: hostConnected, regained: 0, lost: false })
  } else if (contact.connected !== hostConnected) {
    setContact({
      hostKey,
      connected: hostConnected,
      regained: contact.regained + (hostConnected ? 1 : 0),
      lost: !hostConnected
    })
  }
  const regainedContact = contact.regained
  // A paired browser changes its own server as before, so it asks nothing first.
  const gatedEnvironmentId = isWebClientLocation() ? null : environmentId
  const writes = useServerSettingValue({
    environmentId: available ? gatedEnvironmentId : null,
    read: readLinearWrites,
    updateFailedMessage: ''
  })
  const [read, setRead] = useState<ShownRead>(null)
  const issued = useRef(0)
  const visit = useRef(0)
  const left = useRef(new AbortController())
  const pending = useRef({ count: 0, contactReturned: false })
  const order = { issued, visit, left, pending }

  useLayoutEffect(() => {
    const leaving = new AbortController()
    left.current = leaving
    pending.current = { count: 0, contactReturned: false }
    // Leaving the host (or the page) drops every answer still on its way: no update, no re-read.
    return () => {
      visit.current += 1
      leaving.abort()
    }
  }, [hostKey, available])
  useEffect(() => {
    if (!available) {
      return
    }
    // The first ready snapshot of a host just opened is not a return: its opening read is still out.
    if (pending.current.count > 0) {
      pending.current.contactReturned = true
      return
    }
    void readHostStatus(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      hostKey,
      { issued, visit, left, pending },
      setRead
    )
  }, [environmentId, hostKey, available, regainedContact])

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
  // The one read after a change the host made, unless the card has left that host since. The
  // change's own answer is not held back for it.
  const refreshAfterChange = (startedVisit: number): void => {
    if (visit.current === startedVisit) {
      void readHostStatus(target, hostKey, order, setRead)
    }
  }
  return {
    hostKey,
    hostLabel,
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
    recheck: () => {
      if (!available) {
        return
      }
      writes.retry()
      setRead(null)
      void readHostStatus(target, hostKey, order, setRead)
    },
    connect: async (apiKey) => {
      const admission = admit()
      if (typeof admission === 'string') {
        return { ok: false, error: admission }
      }
      const startedVisit = visit.current
      try {
        const result = await linearConnectForTarget(target, apiKey, admission.pin)
        if (result.ok) {
          refreshAfterChange(startedVisit)
        }
        return result
      } catch (error) {
        return { ok: false, error: errorMessage(error) }
      }
    },
    test: async (workspaceId) => {
      // A test can replace or drop the stored key, so it is admitted like a change.
      const admission = admit()
      if (typeof admission === 'string') {
        return { ok: false, error: admission }
      }
      const startedVisit = visit.current
      try {
        const result = await linearTestConnectionForTarget(target, workspaceId, admission.pin)
        // A passing test can re-file the key under another workspace; a key the provider refuses
        // is dropped. Other failures change nothing on the host, so nothing is read.
        if (
          result.ok ||
          looksLikeAuthError(result.error) ||
          isIntegrationCredentialDecryptionError(result.error)
        ) {
          refreshAfterChange(startedVisit)
        }
        return result
      } catch (error) {
        return { ok: false, error: errorMessage(error) }
      }
    },
    disconnect: async (workspaceId) => {
      const admission = admit()
      if (typeof admission === 'string') {
        throw new Error(admission)
      }
      const startedVisit = visit.current
      await linearDisconnectForTarget(target, workspaceId, admission.pin)
      refreshAfterChange(startedVisit)
    }
  }
}
