import { useEffect } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import type { WslHostAddProgress } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { wslHostAddProgressMessage } from '@/runtime/hosts/wsl/add-wsl-host-progress-text'

type HostSetup = { progress: WslHostAddProgress | null }

// Outside the components: a setup outlives the strip, which remounts on every workspace switch.
// A Map: a distro may be called "constructor".
const useHostSetups = create<{ byDistro: ReadonlyMap<string, HostSetup> }>(() => ({
  byDistro: new Map()
}))

/** Strips and cards on screen per distro. */
const surfaces = new Map<string, number>()

/** Each distro's toast: the timer that will show it, or 'shown'. */
const toasts = new Map<string, ReturnType<typeof setTimeout> | 'shown'>()

// Covers a strip's remount, and outlasts sonner's exit animation, which drops a toast reusing its id.
const TOAST_DELAY_MS = 300

function setupToastText(progress: WslHostAddProgress | null): string {
  return (
    (progress && wslHostAddProgressMessage(progress)) ??
    translate(
      'auto.components.sidebar.AddWslHostFormPanel.addingHint',
      'Installing and starting the Orca server in the distro. The first time can take a minute.'
    )
  )
}

/** A distro being set up has exactly one toast while no strip or card shows it, else none. */
function syncToast(key: string): void {
  const id = `wsl-bridge-host-setup:${key}`
  const setup = useHostSetups.getState().byDistro.get(key)
  const current = toasts.get(key)
  if (!setup || surfaces.has(key)) {
    toasts.delete(key)
    if (current === 'shown') {
      toast.dismiss(id)
    } else {
      clearTimeout(current)
    }
  } else if (current === 'shown') {
    toast.loading(setupToastText(setup.progress), { id })
  } else if (current === undefined) {
    const show = (): void => {
      toasts.set(key, 'shown')
      syncToast(key)
    }
    toasts.set(key, setTimeout(show, TOAST_DELAY_MS))
  }
}

function countSurface(key: string, by: 1 | -1): void {
  const count = (surfaces.get(key) ?? 0) + by
  if (count > 0) {
    surfaces.set(key, count)
  } else {
    surfaces.delete(key)
  }
  syncToast(key)
}

function setHostSetup(key: string, setup: HostSetup | undefined): void {
  const byDistro = new Map(useHostSetups.getState().byDistro)
  if (setup) {
    byDistro.set(key, setup)
  } else {
    byDistro.delete(key)
  }
  useHostSetups.setState({ byDistro })
  syncToast(key)
}

export function isWslBridgeHostSetupRunning(distro: string): boolean {
  return useHostSetups.getState().byDistro.has(distro.toLowerCase())
}

/** Runs a distro's host setup so that its strips, cards and menus, or else a toast, show it. */
export async function trackWslBridgeHostSetup<T>(
  distro: string,
  run: () => Promise<T>
): Promise<T> {
  const key = distro.toLowerCase()
  setHostSetup(key, { progress: null })
  // Every window hears every Add's progress.
  const stop = window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
    if (progress.distro.toLowerCase() === key) {
      setHostSetup(key, { progress })
    }
  })
  try {
    return await run()
  } finally {
    stop?.()
    setHostSetup(key, undefined)
  }
}

/** Whether this window is setting up the distro's host. */
export function useWslBridgeHostSetupRunning(distro: string): boolean {
  return useHostSetups((state) => state.byDistro.has(distro.toLowerCase()))
}

/** The same with what it waits for now, for a strip or card that shows both while `onScreen`. */
export function useWslBridgeHostSetup(
  distro: string,
  onScreen: boolean
): { busy: boolean; progress: string | null } {
  const key = distro.toLowerCase()
  const setup = useHostSetups((state) => state.byDistro.get(key))
  useEffect(() => {
    if (!onScreen) {
      return
    }
    countSurface(key, 1)
    return () => countSurface(key, -1)
  }, [key, onScreen])
  return {
    busy: setup !== undefined,
    progress: setup?.progress ? wslHostAddProgressMessage(setup.progress) : null
  }
}

/** For a sidebar card, which stays mounted while the sidebar is closed or hidden. */
export function useWslBridgeCardHostSetup(distro: string): {
  busy: boolean
  progress: string | null
} {
  const listShown = useAppStoreFields(
    ['activeView', 'sidebarOpen', 'settings', 'appRailIntroStage', 'pluginPageKeepsWorkspaceList'],
    selectWorkspaceListShown
  )
  return useWslBridgeHostSetup(distro, listShown)
}
