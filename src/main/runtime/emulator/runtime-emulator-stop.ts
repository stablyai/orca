import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { deviceInUseError } from '../../emulator/emulator-device-occupancy'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-command-host'
import { notifyEmulatorSessionEnded } from './runtime-emulator-renderer-notices'
import type { RuntimeEmulatorTabCommands } from './runtime-emulator-tab-commands'

export type EmulatorStopParams = {
  device?: string
  emulator?: string
  closeTab?: boolean
  /** Stop the device even while other workspaces are attached to it. */
  force?: boolean
}
export type EmulatorStopResult = {
  ok: true
  deviceUdid: string
  closedTabs?: string[]
  /** Only this workspace was detached; others still use the device. */
  stillInUse?: true
}

/** Other workspaces keep their device: a kill then only detaches the caller, a shutdown is refused. */
export async function stopEmulatorDevice(
  host: RuntimeEmulatorCommandHost,
  bridge: EmulatorBridge,
  tabs: RuntimeEmulatorTabCommands,
  action: 'kill' | 'shutdown',
  params: EmulatorStopParams,
  worktreeId: string | undefined
): Promise<EmulatorStopResult> {
  const { udid, holders } = await bridge.targetInUse({
    device: params.device ?? params.emulator,
    worktreeId
  })
  // Read and detach stay synchronous, so of the last two workspaces killing at once one stops the helper.
  const worktreeIds = holders()
  const others = worktreeIds.filter((id) => id !== worktreeId)
  // A caller that names no workspace may be that one holder itself.
  const inUse = !params.force && others.length > (worktreeId ? 0 : 1)
  const attached = worktreeId && bridge.getActiveForWorktree(worktreeId)?.deviceUdid === udid
  if (inUse && action === 'kill' && attached) {
    if (params.closeTab) {
      tabs.assertNonePinned([worktreeId])
    }
    bridge.unregisterActiveEmulator(worktreeId)
    const ended = { deviceUdid: udid, worktreeIds: [worktreeId] }
    notifyEmulatorSessionEnded(host, ended, false)
    return {
      ok: true,
      deviceUdid: udid,
      stillInUse: true,
      ...(await tabs.closeEnded(params, ended))
    }
  }
  if (inUse) {
    const stop = action === 'kill' ? 'stop it' : 'shut it down'
    throw deviceInUseError(udid, others, `Pass --force to ${stop} for them too.`)
  }
  if (params.closeTab) {
    tabs.assertNonePinned(worktreeIds)
  }
  const ended = await bridge[action](udid, worktreeId)
  notifyEmulatorSessionEnded(host, ended, action === 'shutdown')
  return {
    ok: true,
    deviceUdid: ended.deviceUdid,
    ...(await tabs.closeEnded(params, ended))
  }
}
