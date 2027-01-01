import { useMemo } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  describeBunAotRuntime,
  type BunAotRuntimeView
} from '@/components/settings/advanced/bun-aot-runtime-view'
import type {
  BunAotRuntimeApi,
  BunAotRuntimeSession
} from '@/components/settings/advanced/use-bun-aot-runtime-session'

/** A slow download must not hold back a restart the user asked for. */
const RESTART_WAIT_MS = 60_000

export type UpdateSettings = (updates: Partial<GlobalSettings>) => void | Promise<void>

/** Turns the runtime on or off: download, save the choice, then offer the restart that applies it. */
export function useBunAotRuntimeActions(
  runtimeApi: BunAotRuntimeApi,
  session: BunAotRuntimeSession,
  activeInSession: boolean,
  settings: GlobalSettings,
  updateSettings: UpdateSettings
): {
  view: BunAotRuntimeView
  toggle: (checked: boolean) => Promise<void>
  stayOnStandard: () => void | Promise<void>
  retryDownload: () => Promise<void>
  cancelDownload: () => Promise<void>
  relaunch: () => Promise<void>
} {
  const {
    status,
    setStatus,
    setDialogOpen,
    setDialogMode,
    relaunching,
    setRelaunching,
    installingRef
  } = session
  const view = useMemo(
    () => describeBunAotRuntime(settings, status, activeInSession),
    [settings, status, activeInSession]
  )
  const { enabled, busy, retryPersistsOptIn } = view
  const { experimentalBunAotRuntime: savedOptIn, experimentalBunAotRuntimeOptOut: savedOptOut } =
    settings

  const optIn = (): void | Promise<void> =>
    updateSettings({ experimentalBunAotRuntime: true, experimentalBunAotRuntimeOptOut: false })
  const optOut = (): void | Promise<void> =>
    updateSettings({ experimentalBunAotRuntime: false, experimentalBunAotRuntimeOptOut: true })

  const openDialog = (mode: 'enable' | 'disable'): void => {
    setDialogMode(mode)
    setDialogOpen(true)
  }

  const startDownload = async (persistOptIn: boolean): Promise<void> => {
    openDialog('enable')
    const attempt = Symbol('install')
    installingRef.current = attempt
    const next = await runtimeApi.install().catch(() => null)
    const latest = installingRef.current === attempt
    if (latest) {
      installingRef.current = null
    }
    if (!next) {
      return
    }
    setStatus(next)
    if (latest && next.state === 'not-installed' && !next.killSwitched) {
      setDialogOpen(false)
    }
    // Turned off meanwhile: that choice is newer.
    if (latest && persistOptIn && next.state === 'ready' && !next.killSwitched) {
      await optIn()
    }
  }

  const turnOn = async (): Promise<void> => {
    const current = await runtimeApi.getStatus()
    setStatus(current)
    if (current.killSwitched) {
      return
    }
    const persistOptIn = savedOptIn === true || current.enrolledByRollout !== true
    if (current.state !== 'ready' && !current.bundled) {
      void startDownload(persistOptIn)
      return
    }
    const next = current.disabledAfterFailure ? await runtimeApi.install() : current
    setStatus(next)
    if (next.state !== 'ready' || next.killSwitched) {
      return
    }
    if (persistOptIn) {
      await optIn()
    } else if (savedOptOut === true) {
      await updateSettings({ experimentalBunAotRuntimeOptOut: false })
    }
    if (!activeInSession) {
      openDialog('enable')
    }
  }

  const turnOff = async (): Promise<void> => {
    installingRef.current = null
    if (busy) {
      setStatus(await runtimeApi.cancel())
    }
    await optOut()
    if (activeInSession) {
      openDialog('disable')
    }
  }

  const cancelDownload = async (): Promise<void> => {
    installingRef.current = null
    setStatus(await runtimeApi.cancel())
    await optOut()
    setDialogOpen(false)
  }

  const relaunch = async (): Promise<void> => {
    if (relaunching) {
      return
    }
    setRelaunching(true)
    try {
      if (enabled) {
        // Resolves once the terminal daemon's runtime is here too, so this restart applies all of it.
        await Promise.race([
          runtimeApi.install().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, RESTART_WAIT_MS))
        ])
      }
      await window.api.app.relaunch()
    } catch {
      setRelaunching(false)
    }
  }

  return {
    view,
    toggle: (checked) => (checked ? turnOn() : turnOff()),
    stayOnStandard: optOut,
    retryDownload: () => startDownload(retryPersistsOptIn),
    cancelDownload,
    relaunch
  }
}
