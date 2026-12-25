// Who watches each workspace's simulator: a desktop by its paired device, or this host's own window.
// Everyone in a workspace drives the one simulator; a closing pane stops it only once no one else
// watches, and a workspace teammate's forward reaches only the ports of a simulator they attached to.
// A desktop still watches while it holds a connection to the simulator's stream, so a pane that went
// without a word (its window reloaded or crashed while the desktop stayed connected) stops counting.
import { androidViewerAccess } from './android-viewer-access'
import type { AndroidProjectContext } from '../../../shared/emulator/android-project-sharing'
import { scrcpyVideoRegistry } from '../../emulator/scrcpy-video-registry'
import type { RpcContext } from '../rpc/core'
import { holdsForwardConnection } from '../rpc/methods/workspace-ports/paired-forward-connections'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { RuntimeEmulatorAttachParams } from './runtime-emulator-attach'
import type {
  RuntimeEmulatorCommandHost,
  RuntimeEmulatorCommands
} from './runtime-emulator-commands'

export type EmulatorViewer = {
  /** The desktop that streams it; the host's own window and local callers are `host`. */
  device: string
  androidAudience?: RuntimeEmulatorAttachParams['androidAudience']
  /** The socket it attached on, whose close ends its watch; absent for the host's own callers. */
  connectionId?: string
  /** Whether its attach may open or focus the simulator tab in the host's window. */
  showsHostWindow: boolean
}

const HOST_EMULATOR_VIEWER: EmulatorViewer = { device: 'host', showsHostWindow: true }

export function emulatorViewerOf(
  context: Pick<RpcContext, 'pairedDeviceId' | 'connectionId' | 'callerScope' | 'runtime'>,
  project?: AndroidProjectContext
): EmulatorViewer {
  // A teammate's simulator tab is their own; nothing they open reaches the host's window.
  const showsHostWindow = context.callerScope?.kind !== 'bot-share'
  const peer = context.pairedDeviceId
  return peer
    ? {
        device: peer,
        connectionId: context.connectionId,
        showsHostWindow,
        androidAudience: {
          peer,
          access: (device, workspace) =>
            androidViewerAccess(context.runtime.requireStore(), peer, device, workspace, project)
        }
      }
    : { ...HOST_EMULATOR_VIEWER, showsHostWindow }
}

/** The host loopback ports a live session serves: its stream, input socket and accessibility tree. */
function sessionPorts(info: EmulatorSessionInfo): number[] {
  const androidPort = info.backend === 'android' && scrcpyVideoRegistry.pairedPort(info.deviceUdid)
  if (androidPort) {
    return [androidPort]
  }
  return [info.streamUrl, info.wsUrl, info.axUrl].flatMap((raw) => {
    try {
      const port = raw ? Number(new URL(raw).port) : 0
      return port > 0 ? [port] : []
    } catch {
      return []
    }
  })
}

type Commands = Pick<
  RuntimeEmulatorCommands,
  'emulatorAttach' | 'emulatorShutdown' | 'emulatorKill' | 'emulatorCloseTab'
>
type ShutdownParams = Parameters<RuntimeEmulatorCommands['emulatorShutdown']>[0]
type KillParams = Parameters<RuntimeEmulatorCommands['emulatorKill']>[0]
type ViewersHost = Pick<
  RuntimeEmulatorCommandHost,
  | 'getEmulatorBridge'
  | 'resolveEmulatorWorkspaceId'
  | 'resolveEmulatorCleanupWorkspaceId'
  | 'onConnectionClosed'
>

export class EmulatorViewers {
  /** worktree → watching socket (or `host`) → its device. */
  private readonly byWorktree = new Map<string, Map<string, string>>()

  constructor(
    private readonly host: ViewersHost,
    private readonly commands: () => Promise<Commands>
  ) {}

  async emulatorAttach(
    params: RuntimeEmulatorAttachParams,
    viewer: EmulatorViewer = HOST_EMULATOR_VIEWER
  ): ReturnType<Commands['emulatorAttach']> {
    const pairedVideo = viewer.connectionId && params.pairedAndroidVideo
    const { access, ...result } = await (
      await this.commands()
    ).emulatorAttach(
      { ...params, androidAudience: pairedVideo ? viewer.androidAudience : undefined },
      viewer
    )
    if (result.info && params.worktree) {
      const worktreeId = await this.host.resolveEmulatorWorkspaceId(params.worktree)
      const { connectionId } = viewer
      if (connectionId) {
        // Registered first: re-registering a key runs its old cleanup, which would drop this watch.
        this.host.onConnectionClosed?.(
          JSON.stringify(['emulator-viewer', connectionId, worktreeId]),
          () => this.drop(worktreeId, (socket) => socket === connectionId),
          connectionId
        )
      }
      this.watching(worktreeId).set(connectionId ?? viewer.device, viewer.device)
    }
    if (pairedVideo && result.info?.backend === 'android') {
      if (!access || access.peer !== viewer.device) {
        throw new Error('The Android device host did not authorize this viewer.')
      }
      const streamUrl = await scrcpyVideoRegistry.pairedUrl(result.info.deviceUdid, access)
      const wsUrl = streamUrl.replace(/^http:/, 'ws:').replace('/stream.scrcpy', '/control.scrcpy')
      return { ...result, info: { ...result.info, streamUrl, wsUrl } }
    }
    return result
  }

  async emulatorShutdown(
    params: ShutdownParams,
    viewer: EmulatorViewer = HOST_EMULATOR_VIEWER,
    options?: { callerWindowKey?: string }
  ): ReturnType<Commands['emulatorShutdown']> {
    const worktreeId = params.worktree
      ? await this.host.resolveEmulatorCleanupWorkspaceId(params.worktree)
      : undefined
    if (worktreeId && params.managedOnly && !params.device && !params.emulator) {
      // A closed pane: the simulator keeps streaming to whoever else still watches it.
      this.drop(worktreeId, (_socket, device) => device === viewer.device)
      if (this.stillWatched(worktreeId)) {
        return { ok: true }
      }
    }
    const result = await (await this.commands()).emulatorShutdown(params, options)
    if (worktreeId && !params.managedOnly) {
      this.byWorktree.delete(worktreeId)
    }
    return result
  }

  async emulatorKill(params: KillParams): ReturnType<Commands['emulatorKill']> {
    const result = await (await this.commands()).emulatorKill(params)
    if (params.worktree) {
      this.byWorktree.delete(await this.host.resolveEmulatorCleanupWorkspaceId(params.worktree))
    }
    return result
  }

  /** Closes the host's own tabs, then ends their sessions as closing a pane does. */
  async emulatorCloseTab(
    params: Parameters<Commands['emulatorCloseTab']>[0]
  ): Promise<{ closedTabs: string[] }> {
    const { closedTabs, worktreeIds } = await (await this.commands()).emulatorCloseTab(params)
    for (const worktree of worktreeIds) {
      await this.emulatorShutdown({ worktree, managedOnly: true })
    }
    return { closedTabs }
  }

  attachedWorktrees(): string[] {
    return this.host.getEmulatorBridge()?.attachedWorktrees() ?? []
  }

  /** Takes an id, not a selector: a deleted or archived workspace no longer resolves. */
  async releaseRemovedWorkspace(worktreeId: string): Promise<void> {
    this.byWorktree.delete(worktreeId)
    await this.host.getEmulatorBridge()?.shutdownActiveManagedForWorktree(worktreeId)
  }

  /** The host loopback ports of the live sessions `device` attached to, which it may forward. */
  portsWatchedBy(device: string): ReadonlySet<number> {
    const bridge = this.host.getEmulatorBridge()
    return new Set(
      [...this.byWorktree]
        .filter(([, watching]) => [...watching.values()].includes(device))
        .flatMap(([worktreeId]) => {
          const info = bridge?.getActiveForWorktree(worktreeId)
          return info ? sessionPorts(info) : []
        })
    )
  }

  private stillWatched(worktreeId: string): boolean {
    const info = this.host.getEmulatorBridge()?.getActiveForWorktree(worktreeId)
    const ports = info ? sessionPorts(info) : []
    return [...(this.byWorktree.get(worktreeId)?.values() ?? [])].some(
      (device) => device === HOST_EMULATOR_VIEWER.device || holdsForwardConnection(device, ports)
    )
  }

  private watching(worktreeId: string): Map<string, string> {
    let watching = this.byWorktree.get(worktreeId)
    if (!watching) {
      watching = new Map()
      this.byWorktree.set(worktreeId, watching)
    }
    return watching
  }

  private drop(worktreeId: string, ends: (socket: string, device: string) => boolean): void {
    const watching = this.byWorktree.get(worktreeId)
    for (const [socket, device] of watching ?? []) {
      if (ends(socket, device)) {
        watching?.delete(socket)
      }
    }
    if (watching?.size === 0) {
      this.byWorktree.delete(worktreeId)
    }
  }
}
