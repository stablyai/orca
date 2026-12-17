import { getPtyIpc } from '../pty-host-bindings'
import type { PtyIpcSession } from '../session'
import { admitRendererInput } from './renderer-input'
import { installPtyTerminalAttentionIpcHandler } from './terminal-attention'
import { observeTerminalUserInput } from '../../../telemetry/protected-milestones'

export function installPtyWriteIpcHandlers(session: PtyIpcSession): void {
  const ipcMain = getPtyIpc()
  const { runtime, ptyWindowHolders } = session
  // Input from every client lands here; agent sleep reads it back with who else is viewing.
  installPtyTerminalAttentionIpcHandler(session)

  ipcMain.removeAllListeners('pty:noteUserInput')
  ipcMain.on('pty:noteUserInput', (event) => {
    if (ptyWindowHolders.resolveSlotForSender(event.sender)) {
      observeTerminalUserInput()
    }
  })

  ipcMain.removeHandler('pty:evaluateDraftHook')
  ipcMain.handle(
    'pty:evaluateDraftHook',
    async (
      event,
      args: unknown
    ): Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }> => {
      if (!admitRendererInput(ptyWindowHolders, event, args)) {
        return { allowed: false }
      }
      const enter =
        typeof args === 'object' && args !== null && 'enter' in args && args.enter === true
      if (!runtime) {
        return { allowed: true, text: args.data, enter }
      }
      return runtime.evaluateLaunchDraftPluginHook(args.id, args.data, args.inputKind, enter)
    }
  )
}
