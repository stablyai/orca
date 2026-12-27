import { create } from 'zustand'
import type { WslHostAddProgress } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslHostAddProgressMessage } from '@/runtime/hosts/wsl/add-wsl-host-progress-text'

type HostSetup = { runs: number; progress: WslHostAddProgress | null }

// Outside the components: a setup outlives the strip, which remounts on every workspace switch.
const useHostSetups = create<Record<string, HostSetup | undefined>>(() => ({}))

/** Runs a distro's host setup and lets every surface of that distro show it. */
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
  // Every window hears every Add's progress.
  const stop = window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
    if (progress.distro.toLowerCase() === key) {
      update((setup) => ({ ...setup, progress }))
    }
  })
  try {
    return await run()
  } finally {
    stop?.()
    update(({ runs, progress }) => ({ runs: runs - 1, progress: runs > 1 ? progress : null }))
  }
}

/** Whether this window is setting up the distro's host, and what that waits for now. */
export function useWslBridgeHostSetup(distro: string): { busy: boolean; progress: string | null } {
  const setup = useHostSetups((state) => state[distro.toLowerCase()])
  return {
    busy: (setup?.runs ?? 0) > 0,
    progress: setup?.progress ? wslHostAddProgressMessage(setup.progress) : null
  }
}
