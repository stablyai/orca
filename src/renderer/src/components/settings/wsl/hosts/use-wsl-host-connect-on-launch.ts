import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type WslHostConnectOnLaunch = {
  /** Absent means on (#49559): only a host the user turned off reads false. */
  isOn: (environmentId: string) => boolean
  /** Null when this main can't save the switch (an older preload). */
  set: ((environmentId: string, enabled: boolean) => void) | null
}

/** Each WSL host's "Connect on launch" switch: read from main, saved there, shown optimistically. */
export function useWslHostConnectOnLaunch(
  hosts: readonly { id: string }[]
): WslHostConnectOnLaunch {
  const t = useTranslate()
  const api = window.api.runtimeEnvironments?.wslHosts
  const [values, setValues] = useState<Readonly<Record<string, boolean>>>({})
  // Re-read when the host list changes, so an added host shows its stored value.
  const hostKey = hosts.map((host) => host.id).join('\n')
  useEffect(() => {
    if (!hostKey || !api?.getConnectOnLaunch) {
      return
    }
    let cancelled = false
    void api
      .getConnectOnLaunch()
      .then((stored) => {
        if (!cancelled) {
          setValues(stored)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [api, hostKey])
  const save = api?.setConnectOnLaunch
  return {
    isOn: (environmentId) => values[environmentId] !== false,
    set: save
      ? (environmentId, enabled) => {
          const previous = values[environmentId]
          setValues((current) => ({ ...current, [environmentId]: enabled }))
          save({ environmentId, enabled }).catch((error: unknown) => {
            setValues((current) => ({ ...current, [environmentId]: previous ?? true }))
            toast.error(
              readIpcErrorDetail(error) ??
                t(
                  'auto.components.settings.wslHosts.connectOnLaunchSaveFailed',
                  'Could not save Connect on launch.'
                )
            )
          })
        }
      : null
  }
}
