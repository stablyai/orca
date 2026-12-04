import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Translate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { HostNotificationSettings } from '../../../../../shared/notifications/notification-settings-types'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting,
  type HostOwnedSettingKey,
  type HostOwnedSettings
} from '../../../../../shared/settings/host-owned-settings'

/** `unsupported`: an older host that neither reports nor accepts the setting. */
export type HostSetting<V> =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error' }
  | { state: 'ready'; value: V }

/** `read-only`: the host reports its value but would refuse a write (an older host). */
export type HostOwnedSetting<V> = HostSetting<V> | { state: 'read-only'; value: V }

/** What settings.get/update answer with: this host's client-visible settings. */
export type HostSettingsReply = Partial<GlobalSettings> & {
  hostNotifications?: Partial<HostNotificationSettings>
}

type HostSettings = { settings: HostSettingsReply }

const HOST_SETTINGS_TIMEOUT_MS = 15_000
type SharedHostSettingsRead = {
  result: Promise<HostSettings>
  admission: AbortController
  readers: number
  sent: boolean
}
// Rows of one pane mount together; they share one settings.get per host.
const inFlightReads = new Map<string, SharedHostSettingsRead>()

type HostSettingsRead = { result: Promise<HostSettings>; release: () => void }

/** Joins the host's pending settings.get or starts one. `release` (call once) stops a read that
 *  no row waits for any more from reaching the host, unless it was already sent. */
function joinHostSettingsRead(environmentId: string): HostSettingsRead {
  let read = inFlightReads.get(environmentId)
  if (!read) {
    const started: SharedHostSettingsRead = {
      result: Promise.resolve({ settings: {} }),
      admission: new AbortController(),
      readers: 0,
      sent: false
    }
    started.result = callRuntimeRpc<HostSettings>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      {
        timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
        admissionSignal: started.admission.signal,
        beforeSend: () => {
          started.sent = true
        }
      }
    ).finally(() => {
      if (inFlightReads.get(environmentId) === started) {
        inFlightReads.delete(environmentId)
      }
    })
    inFlightReads.set(environmentId, started)
    read = started
  }
  const joined = read
  joined.readers += 1
  return {
    result: joined.result,
    release: () => {
      joined.readers -= 1
      if (joined.readers > 0 || joined.sent) {
        return
      }
      joined.admission.abort()
      if (inFlightReads.get(environmentId) === joined) {
        inFlightReads.delete(environmentId)
      }
    }
  }
}

/** `afterPending`: a retry wants an answer newer than the read already under way. */
function readHostSettings(environmentId: string, afterPending = false): HostSettingsRead {
  if (!afterPending || !inFlightReads.has(environmentId)) {
    return joinHostSettingsRead(environmentId)
  }
  let held = joinHostSettingsRead(environmentId)
  let released = false
  const reread = (): Promise<HostSettings> => {
    if (released) {
      return Promise.reject(new Error('Host settings read released'))
    }
    held = joinHostSettingsRead(environmentId)
    return held.result
  }
  return {
    result: held.result.then(reread, reread),
    release: () => {
      released = true
      held.release()
    }
  }
}

/** Reads one value from a server's settings and writes updates back. `read` must be stable and
 *  returns undefined for an older host; settings.update is strict, so such a host would refuse the write. */
export function useServerSettingValue<T>(args: {
  environmentId: string | null
  read: (settings: HostSettingsReply) => T | undefined
  updateFailedMessage: string
}): {
  setting: HostSetting<T>
  /** `shown` displays at once, so a second edit builds on it (list rows derive the next value). */
  update: (updates: Record<string, unknown>, shown?: T, onFailure?: () => void) => Promise<void>
  retry: () => void
} {
  const { environmentId, read, updateFailedMessage } = args
  const [remote, setRemote] = useState<{
    environmentId: string
    confirmed: HostSetting<T>
    optimistic?: T
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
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
  const settle = useCallback(
    (owner: string, settings: HostSettingsReply): void => {
      const value = read(settings)
      setRemote({
        environmentId: owner,
        confirmed: value === undefined ? { state: 'unsupported' } : { state: 'ready', value }
      })
    },
    [read]
  )
  const failRead = useCallback((owner: string): void => {
    setRemote((prev) => ({
      environmentId: owner,
      confirmed:
        prev?.environmentId === owner && prev.confirmed.state === 'ready'
          ? prev.confirmed
          : { state: 'error' }
    }))
  }, [])
  const retry = useCallback(() => {
    if (!environmentId) {
      return
    }
    setRemote((prev) =>
      prev?.environmentId === environmentId && prev.confirmed.state === 'error' ? null : prev
    )
    setAttempt((count) => count + 1)
  }, [environmentId])

  useEffect(() => {
    // Bumped for this computer too: a failed write for the host just left must not re-read it.
    const loaded = ++generation.current
    if (!environmentId) {
      return
    }
    let current = true
    const read = readHostSettings(environmentId, attempt > 0)
    void read.result.then(
      (result) => {
        if (current && loaded === generation.current) {
          settle(environmentId, result.settings)
        }
      },
      (error: unknown) => {
        if (current && loaded === generation.current) {
          console.error('Failed to load host settings:', error)
          failRead(environmentId)
        }
      }
    )
    return () => {
      current = false
      read.release()
    }
  }, [environmentId, settle, failRead, attempt, regainedContact])

  const selected = remote?.environmentId === environmentId ? remote : null
  return {
    setting:
      selected?.optimistic !== undefined
        ? { state: 'ready', value: selected.optimistic }
        : (selected?.confirmed ?? { state: 'loading' }),
    retry,
    update: async (updates, shown, onFailure) => {
      if (!environmentId) {
        return
      }
      const written = ++generation.current
      if (shown !== undefined) {
        setRemote((prev) => ({
          environmentId,
          confirmed: prev?.environmentId === environmentId ? prev.confirmed : { state: 'loading' },
          optimistic: shown
        }))
      }
      try {
        const result = await callRuntimeRpc<HostSettings>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        if (written === generation.current) {
          settle(environmentId, result.settings)
        }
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
          setAttempt((count) => count + 1)
        }
      }
    }
  }
}

/** The picked host's name, or this computer's. */
export function useSettingsHostLabel(owner: RuntimeClientTarget): string {
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const hostName = useAppStateValue((state) =>
    environmentId
      ? state.runtimeEnvironments.find((entry) => entry.id === environmentId)?.name
      : null
  )
  return hostName ?? getLocalExecutionHostLabel()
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
  setting: HostOwnedSetting<HostOwnedSettings[K]>
  update: (value: HostOwnedSettings[K]) => Promise<void>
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
      update: async (value) => {
        try {
          await updateLocalSettings({ [settingKey]: value })
        } catch (error) {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
        }
      }
    }
  }
  if (gone) {
    return { setting: { state: 'error' }, update: async () => {} }
  }
  const reported = remote.setting
  return {
    setting:
      reported.state === 'ready'
        ? { state: reported.value.writable ? 'ready' : 'read-only', value: reported.value.value }
        : reported,
    update: (value) => remote.update({ [settingKey]: value }, { value, writable: true })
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
