import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'

const MAX_ATTENTION_PTY_IDS = 10_000

/** Agent sleep in this window must see what paired clients and phones are doing with its PTYs. */
export function installPtyTerminalAttentionIpcHandler(deps: {
  ptyWindowHolders?: PtyWindowHolderRegistry
  runtime?: OrcaRuntimeService
}): void {
  const ipcMain = getPtyIpc()
  ipcMain.removeHandler('pty:getTerminalAttention')
  ipcMain.handle(
    'pty:getTerminalAttention',
    (event, ids: unknown): Record<string, RuntimeTerminalAttention> => {
      const { runtime, ptyWindowHolders } = deps
      const trustedSender =
        ptyWindowHolders !== undefined
          ? ptyWindowHolders.resolveSlotForSender(event.sender) !== null
          : 'trustedMainWindow' in event && event.trustedMainWindow === true
      if (!runtime || !trustedSender || !Array.isArray(ids) || ids.length > MAX_ATTENTION_PTY_IDS) {
        return {}
      }
      const attention: Record<string, RuntimeTerminalAttention> = {}
      for (const id of ids) {
        if (typeof id === 'string' && id.length > 0) {
          attention[id] = runtime.parts.views.getTerminalAttention(id)
        }
      }
      return attention
    }
  )
}
