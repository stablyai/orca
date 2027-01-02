import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { WslMovePresence } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import type { WslMoveReloadableWindow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'
import type { connectWslMoveHost } from './wsl-move-host-wiring'

export type WslMoveWindows = {
  isMainWindow: (senderId: number) => boolean
  mainWindow: () => BrowserWindow | null
  fullAppWindows: () => readonly { window: BrowserWindow }[]
  windowByKey: (key: string) => BrowserWindow | undefined
  sendToMainWindow: (channel: string, ...args: unknown[]) => void
  sendToAllFullWindows: (channel: string, ...args: unknown[]) => void
  replies: FanoutEventSource
  reloadableWindow: (contents: WebContents) => WslMoveReloadableWindow
  presence: () => WslMovePresence | Promise<WslMovePresence>
}

export type WslMoveRegistrar = Pick<IpcMain, 'handle' | 'removeHandler'>

export type WslMovePorts = {
  restart: (
    event: IpcMainInvokeEvent,
    reason: 'wsl-drive-conversion' | 'distro-worktree-move'
  ) => void
  registrar: WslMoveRegistrar
  windows: WslMoveWindows
  userDataPath: string
  appVersion: () => string
  ensureStartup: (userDataPath: string, store: Store) => Parameters<typeof connectWslMoveHost>[3]
  connectHost: typeof connectWslMoveHost
}
