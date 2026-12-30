import { app } from 'electron'
import type { GpuPreference } from '#shared/settings/gpu-preference'
import { mainProcessState } from '../main-process-state'
import { readProfileLaunchGpuPreference } from './gpu-preference-marker'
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

// Set once this process is committed to relaunching into a profile; its registry value is then final.
let isRelaunchingIntoProfile = false

/** Queued including the lazy import, so a restart can wait for the whole sync. */
export function queueGpuPreferenceRegistrySync(
  preference: GpuPreference,
  trigger: WindowsGpuPreferenceTrigger,
  userDataPath: string
): void {
  // A setting changed while this profile closes must not replace the opened profile's choice.
  if (mayWriteGpuRegistry() && !isRelaunchingIntoProfile) {
    void enqueueGpuPreferenceRegistrySync(() => syncRegistry(preference, trigger, userDataPath))
  }
}

/**
 * Windows picks the GPU as the process starts, so a relaunch into a profile first writes the choice
 * that launch will apply. Call again for the profile that stays active if the switch fails.
 */
export function queueRelaunchProfileGpuPreference(profileId: string, userDataPath: string): void {
  if (!mayWriteGpuRegistry()) {
    return
  }
  isRelaunchingIntoProfile = true
  void enqueueGpuPreferenceRegistrySync(async () => {
    const preference = await readProfileLaunchGpuPreference(userDataPath, profileId)
    await syncRegistry(preference, 'startup', userDataPath)
  })
}
