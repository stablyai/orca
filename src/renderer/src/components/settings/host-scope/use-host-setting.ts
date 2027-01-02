import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useLocalHostRename, useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Translate } from '@/i18n/use-translate'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isConnectedRuntimeHostState } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import {
  HOST_SETTINGS_TIMEOUT_MS,
  readHostSettings,
  retryFailedHostSettingsRead
} from './host-settings-read'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting,
  type HostOwnedSettingKey,
  type HostOwnedSettings
} from '#shared/settings/host-owned-settings'

/** `unsupported`: an older host that neither reports nor accepts the setting. */
export type HostSetting<V> =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error' }
  | { state: 'ready'; value: V }

/** Reads one value from a server's settings and writes updates back. `read` must be stable and
 *  returns undefined for an older host; settings.update is strict, so such a host would refuse the write. */
export function useServerSettingValue<T>(args: {
  environmentId: string | null
  connectionEpoch?: string
  read: (settings: HostSettingsReply) => T | undefined
  updateFailedMessage: string
}): {
  setting: HostSetting<T>
  /** `shown` displays at once, so a second edit builds on it (list rows derive the next value). */
  update: (updates: Record<string, unknown>, shown?: T, onFailure?: () => void) => Promise<boolean>
  retry: () => void
} {
  const { environmentId, connectionEpoch, read, updateFailedMessage } = args
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined),
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined)
  )
  const ownerKey = environmentId
    ? `${environmentId}@${pairingRevision ?? ''}${connectionEpoch ? `/${connectionEpoch}` : ''}`
    : null
  const [remote, setRemote] = useState<{
    ownerKey: string
    confirmed: HostSetting<T>
    optimistic?: T
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // Not `attempt`: a re-read after a failed write is no retry, so later reads still share one request.
  const [rereads, setRereads] = useState(0)
  const hostConnected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : false
  )
  // Regained contact re-reads; lost contact has nothing new to read.
  const [contact, setContact] = useState({ connected: hostConnected, regained: 0 })
  if (contact.connected !== hostConnected) {
    setContact({ connected: hostConnected, regained: contact.regained + (hostConnected ? 1 : 0) })
  }
  const regainedContact = contact.regained
  // A slower reply to an earlier write, or one from the previous host, must not undo a later state.
  const generation = useRef(0)
  // The newest request whose reply is shown or confirmed, so an older one never replaces it.
  const answered = useRef(0)
  // The failed write whose re-read the effect owes.
  const owedReread = useRef<{ ownerKey: string; written: number } | null>(null)
  // Only the explicit retry forces afterPending so later host switches still share one settings.get.
  const owedRetry = useRef<string | null>(null)
  const settle = useCallback(
    (owner: string, settings: HostSettingsReply, request: number): void => {
      if (request < answered.current) {
        return
      }
      answered.current = request
      const value = read(settings)
      const confirmed: HostSetting<T> =
        value === undefined ? { state: 'unsupported' } : { state: 'ready', value }
      // A later write still shows its own value, and falls back to this one if it fails.
      const superseded = request !== generation.current
      setRemote((prev) =>
        !superseded
          ? { ownerKey: owner, confirmed }
          : prev?.ownerKey === owner
            ? { ...prev, confirmed }
            : prev
      )
    },
    [read]
  )
  const failRead = useCallback((owner: string): void => {
    setRemote((prev) => ({
      ownerKey: owner,
      confirmed:
        prev?.ownerKey === owner && prev.confirmed.state === 'ready'
          ? prev.confirmed
          : { state: 'error' }
    }))
  }, [])
  const retry = useCallback(() => {
    if (!ownerKey) {
      return
    }
    setRemote((prev) =>
      prev?.ownerKey === ownerKey && prev.confirmed.state === 'error' ? null : prev
    )
    owedRetry.current = ownerKey
    setAttempt((count) => count + 1)
  }, [ownerKey])

  useEffect(() => {
    const owed = owedReread.current
    owedReread.current = null
    const rereading = owed !== null && owed.ownerKey === ownerKey
    const retryPending = owedRetry.current
    owedRetry.current = null
    const retrying = retryPending !== null && retryPending === ownerKey
    // A later edit took over the failed write: its own reply settles the value.
    if (rereading && owed.written !== generation.current) {
      return
    }
    // The re-read stands in for its failed write, so a later edit still outranks it.
    // Bumped for this computer too: a failed write for the host just left must not re-read it.
    const loaded = rereading ? owed.written : ++generation.current
    if (!environmentId || !ownerKey) {
      return
    }
    let current = true
    // A read already under way may predate the failed write, so its re-read waits for a newer answer.
    const read = readHostSettings(environmentId, retrying || rereading, connectionEpoch)
    void read.result.then(
      (result) => {
        if (current && loaded === generation.current) {
          settle(ownerKey, result.settings, loaded)
        }
      },
      (error: unknown) => {
        if (current && loaded === generation.current) {
          console.error('Failed to load host settings:', error)
          failRead(ownerKey)
        }
      }
    )
    return () => {
      current = false
      read.release()
    }
  }, [
    environmentId,
    connectionEpoch,
    ownerKey,
    settle,
    failRead,
    attempt,
    rereads,
    regainedContact
  ])

  const selected = remote?.ownerKey === ownerKey ? remote : null
  const retryKey = hostConnected && selected?.confirmed.state === 'error' ? ownerKey : null
  useEffect(
    () =>
      retryKey
        ? retryFailedHostSettingsRead(retryKey, () => setAttempt((count) => count + 1))
        : undefined,
    [retryKey]
  )
  return {
    setting:
      selected?.optimistic !== undefined
        ? { state: 'ready', value: selected.optimistic }
        : (selected?.confirmed ?? { state: 'loading' }),
    retry,
    update: async (updates, shown, onFailure) => {
      if (!environmentId || !ownerKey) {
        return false
      }
      const written = ++generation.current
      if (shown !== undefined) {
        setRemote((prev) => ({
          ownerKey,
          confirmed: prev?.ownerKey === ownerKey ? prev.confirmed : { state: 'loading' },
          optimistic: shown
        }))
      }
      try {
        const result = await callRuntimeRpc(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          {
            timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
            expectedEnvironmentPairingRevision: pairingRevision
          }
        )
        settle(ownerKey, result.settings, written)
        return true
      } catch (error) {
        // Text rows write per keystroke; one toast per host.
        toast.error(updateFailedMessage, {
          id: `host-setting:${environmentId}`,
          description: errorMessage(error)
        })
        onFailure?.()
        // Put back what the host really has, unless a later edit or another host took over.
        // The effect does the read, so closing Settings or switching host starts none.
        if (written === generation.current) {
          owedReread.current = { ownerKey, written }
          setRereads((count) => count + 1)
        }
        return false
      }
    }
  }
}

/** The picked host's name, or this computer's. */
export function useSettingsHostLabel(owner: RuntimeClientTarget): string {
  const hostName = useSavedHostName(owner.kind === 'environment' ? owner.environmentId : null)
  const localRename = useLocalHostRename()
  return (owner.kind === 'environment' ? hostName : localRename) ?? getLocalExecutionHostLabel()
}

/** Reads and writes one setting on the host that owns it: this app's settings, or a server's. */
export function useHostSetting<K extends HostOwnedSettingKey>(args: {
  owner: RuntimeClientTarget
  /** False once the picked host left the catalog: nothing is read, and this computer's value never stands in. */
  available?: boolean
  settingKey: K
  /** This app's own settings, used when the owner is this app. */
  localSettings: Partial<GlobalSettings>
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  updateFailedMessage: string
}): {
  setting: HostSetting<HostOwnedSettings[K]>
  /** The host reports the value but would refuse a write (an older host). Rows that ignore this still show the value. */
  readOnly: boolean
  update: (value: HostOwnedSettings[K]) => Promise<boolean>
  /** What the owner has saved now, for a write that builds on it; null when it could not be read. */
  readSaved: () => Promise<HostOwnedSettings[K] | null>
} {
  const { owner, settingKey, localSettings, updateLocalSettings, updateFailedMessage } = args
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const gone = args.available === false
  const read = useCallback(
    (settings: HostSettingsReply) => {
      const value = readHostOwnedSetting(settings, settingKey)
      return value === undefined
        ? undefined
        : { value, writable: hostAcceptsSettingWrite(settings, settingKey) }
    },
    [settingKey]
  )
  const remote = useServerSettingValue({
    environmentId: gone ? null : environmentId,
    read,
    updateFailedMessage
  })

  if (!environmentId) {
    return {
      setting: { state: 'ready', value: resolveHostOwnedSetting(localSettings, settingKey) },
      readOnly: false,
      update: async (value) => {
        try {
          await updateLocalSettings({ [settingKey]: value })
          return true
        } catch (error) {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
          return false
        }
      },
      readSaved: async () => {
        try {
          return resolveHostOwnedSetting(await window.api.settings.get(), settingKey)
        } catch (error) {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
          return null
        }
      }
    }
  }
  if (gone) {
    return {
      setting: { state: 'error' },
      readOnly: false,
      update: async () => false,
      readSaved: async () => null
    }
  }
  const reported = remote.setting
  return {
    setting:
      reported.state === 'ready' ? { state: 'ready', value: reported.value.value } : reported,
    readOnly: reported.state === 'ready' && !reported.value.writable,
    update: (value) => remote.update({ [settingKey]: value }, { value, writable: true }),
    readSaved: async () => {
      try {
        const { settings } = await readHostSettings(environmentId, true).result
        return readHostOwnedSetting(settings, settingKey) ?? null
      } catch (error) {
        toast.error(updateFailedMessage, {
          id: `host-setting:${environmentId}`,
          description: errorMessage(error)
        })
        return null
      }
    }
  }
}

export function getHostSettingUnsupportedNote(host: string, t: Translate): string {
  return t(
    'components.settings.hostScope.updateHostToChange',
    'Update Orca on {{host}} to change this setting there.',
    { host }
  )
}

export function getHostSettingUpdateFailedMessage(host: string, t: Translate): string {
  return t(
    'components.settings.hostScope.updateFailed',
    "Couldn't update the setting on {{host}}.",
    { host }
  )
}
