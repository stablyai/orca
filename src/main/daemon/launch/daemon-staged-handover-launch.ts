import { randomUUID } from 'node:crypto'
import { launchMacDaemonFromStableBundle } from '../executable-host/macos/macos-daemon-launchd'
import { materializeRelocatedDaemonHost } from '../executable-host/windows/daemon-host-relocation'
import { resolveDaemonFdClosingExec } from './daemon-fd-closing-exec'
import { launchDaemonChild, terminateLaunchedDaemonChild } from './daemon-launched-child'
import type { DaemonProcessHandle } from './daemon-spawner'
import type { resolveAppImageDaemonLaunch } from '../executable-host/linux/daemon-appimage-launch'
import type { resolveAppImageGenerationDaemonLaunch } from '../executable-host/linux/daemon-appimage-generation-launch'

const MAC_STABLE_LAUNCH_HANDOFF_MS = 10_000

export async function launchStagedHandoverDaemon(params: {
  launchParams: {
    entryPath: string
    userDataPath: string
    macosLoginSessionWatch: boolean
    startupTimeoutMs?: number
    spawnAdmission?: 'observe' | 'enforce'
  }
  runtimeDir: string
  entryPath: string
  policy: {
    macLaunchdLabelSuffix?: string
    entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
  }
  appImage: ReturnType<typeof resolveAppImageDaemonLaunch>
  generation: ReturnType<typeof resolveAppImageGenerationDaemonLaunch>
  stagingSocket: string
  stagingToken: string
}): Promise<DaemonProcessHandle | null> {
  const stagedParams = {
    ...params.launchParams,
    socketPath: params.stagingSocket,
    tokenPath: params.stagingToken,
    pidPath: '',
    launchNonce: randomUUID()
  }
  const macStaged = await launchMacDaemonFromStableBundle(
    {
      ...stagedParams,
      runtimeDir: params.runtimeDir,
      macLaunchdLabelSuffix: `${params.policy.macLaunchdLabelSuffix ?? 'primary'}-ho`,
      entryFileName: params.policy.entryFileName
    },
    Date.now() + MAC_STABLE_LAUNCH_HANDOFF_MS
  )
  if (macStaged) {
    return macStaged
  }
  const relocated = await materializeRelocatedDaemonHost()
  const fdExec = await resolveDaemonFdClosingExec()
  const launched = await launchDaemonChild({
    ...stagedParams,
    forkEntryPath: relocated ? relocated.entryPath : params.entryPath,
    relocatedExecPath: relocated?.execPath,
    appImage: relocated ? undefined : (params.appImage ?? undefined),
    extractedGeneration:
      params.generation && 'launch' in params.generation ? params.generation.launch : undefined,
    fdClosingExec: fdExec
  })
  return { shutdown: () => terminateLaunchedDaemonChild(launched.child) }
}
