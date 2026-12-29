import { app } from 'electron'
import type { GpuPreference } from '#shared/settings/gpu-preference'
import { mainProcessState } from '../main-process-state'
import { readProfileGpuPreference } from './gpu-preference-marker'
import type { WindowsGpuPreferenceTrigger } from './windows-gpu-preference-plan'
import { enqueueGpuPreferenceRegistrySync } from './windows-gpu-preference-sync-queue'

function mayWriteGpuRegistry(): boolean {
  // A safe-graphics launch is recovering from GPU crashes; do not reinforce the choice that may cause them.
  // Dev runs share electron.exe with every Electron app, so only a packaged exe gets a registry value.
  return (
    process.platform === 'win32' && app.isPackaged && !mainProcessState.gpuFallbackActiveThisLaunch
  )
}

async function syncRegistry(
  preference: GpuPreference,
  trigger: WindowsGpuPreferenceTrigger,
  userDataPath: string
): Promise<void> {
  const { syncWindowsGpuPreferenceRegistry } = await import('./windows-gpu-preference-registry')
  await syncWindowsGpuPreferenceRegistry({
    preference,
    trigger,
    exePath: process.execPath,
    userDataPath
  })
}

/** Queued including the lazy import, so a restart can wait for the whole sync. */
export function queueGpuPreferenceRegistrySync(
  preference: GpuPreference,
  trigger: WindowsGpuPreferenceTrigger,
  userDataPath: string
): void {
  if (mayWriteGpuRegistry()) {
    void enqueueGpuPreferenceRegistrySync(() => syncRegistry(preference, trigger, userDataPath))
  }
}

/**
 * Windows picks the GPU as the process starts, so a profile switch writes the destination's choice
 * before the relaunch, as that profile's own startup would. A profile with no recorded choice is
 * left to its startup.
 */
export function queueDestinationProfileGpuPreference(
  profileId: string,
  userDataPath: string
): void {
  if (!mayWriteGpuRegistry()) {
    return
  }
  void enqueueGpuPreferenceRegistrySync(async () => {
    const preference = await readProfileGpuPreference(userDataPath, profileId)
    if (preference !== null) {
      await syncRegistry(preference, 'startup', userDataPath)
    }
  })
}
