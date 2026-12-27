import { useEffect } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import type { WslHostAddProgress } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslHostAddProgressMessage } from '@/runtime/hosts/wsl/add-wsl-host-progress-text'

type HostSetup = { runs: number; progress: WslHostAddProgress | null }

// Outside the components: a setup outlives the strip, which remounts on every workspace switch.
const useHostSetups = create<Record<string, HostSetup | undefined>>(() => ({}))

/** Mounted strips and cards per distro. */
const surfaces = new Map<string, number>()

function setupToastText(progress: WslHostAddProgress | null): string {
  return (
    (progress && wslHostAddProgressMessage(progress)) ??
    translate(
      'auto.components.sidebar.AddWslHostFormPanel.addingHint',
      'Installing and starting the Orca server in the distro. The first time can take a minute.'
    )
  )
}

/**
 * Runs a distro's host setup and lets every surface of that distro show it. Started where none is
 * on screen, as from a project's menu, it shows a toast instead.
 */
export async function trackWslBridgeHostSetup<T>(
  distro: string,
  run: () => Promise<T>
): Promise<T> {
  const key = distro.toLowerCase()
  const update = (change: (setup: HostSetup) => HostSetup): void =>
    useHostSetups.setState((state) => ({
      [key]: change(state[key] ?? { runs: 0, progress: null })
    }))
  update((setup) => ({ ...setup, runs: setup.runs + 1 }))
  const toastId = surfaces.has(key) ? null : toast.loading(setupToastText(null))
  // Every window hears every Add's progress.
  const stop = window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
    if (progress.distro.toLowerCase() === key) {
      update((setup) => ({ ...setup, progress }))
      if (toastId !== null) {
        toast.loading(setupToastText(progress), { id: toastId })
      }
    }
  })
  try {
    return await run()
  } finally {
    stop?.()
    if (toastId !== null) {
      toast.dismiss(toastId)
    }
    update(({ runs, progress }) => ({ runs: runs - 1, progress: runs > 1 ? progress : null }))
  }
}

/** Whether this window is setting up the distro's host, and what that waits for now. */
export function useWslBridgeHostSetup(distro: string): { busy: boolean; progress: string | null } {
  const key = distro.toLowerCase()
  const setup = useHostSetups((state) => state[key])
  useEffect(() => {
    surfaces.set(key, (surfaces.get(key) ?? 0) + 1)
    return () => {
      const left = (surfaces.get(key) ?? 1) - 1
      if (left > 0) {
        surfaces.set(key, left)
      } else {
        surfaces.delete(key)
      }
    }
  }, [key])
  return {
    busy: (setup?.runs ?? 0) > 0,
    progress: setup?.progress ? wslHostAddProgressMessage(setup.progress) : null
  }
}
