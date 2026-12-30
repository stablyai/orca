import type { PtyCellSize } from '../../../../../../shared/terminal/pty/pty-cell-size'
import { admitTerminalNoticeLifetime } from '@/store/terminals/retirement/terminal-notice-lifetime'
import { hasPreHandlerPtyExit } from '../delivery/pty-pre-handler-buffer'
import { ensurePtyDispatcher } from '../delivery/pty-dispatcher'
import type { IpcPtySessionHandlers } from './ipc-pty-session-handlers'
import { getRememberedLocalPtyEffectiveShell } from './local-pty-effective-shell'
import type { PtyTransport } from '../pty-transport-types'

type PtyAttachOptions = Parameters<PtyTransport['attach']>[0]

type IpcPtyAttachContext = {
  getCellSize?: () => PtyCellSize | undefined
  handlers: IpcPtySessionHandlers
  isDestroyed: () => boolean
  bind: (id: string) => void
  noteEffectiveShell?: (shell: string) => void
  isCurrent: (id: string) => boolean
  setCallbacks: (callbacks: PtyAttachOptions['callbacks']) => void
}

export function attachIpcPty(options: PtyAttachOptions, context: IpcPtyAttachContext): void {
  context.setCallbacks(options.callbacks)
  ensurePtyDispatcher()
  if (context.isDestroyed()) {
    return
  }

  const id = options.existingPtyId
  const rememberedShell = getRememberedLocalPtyEffectiveShell(id)
  if (rememberedShell) {
    context.noteEffectiveShell?.(rememberedShell)
  }
  context.bind(id)
  context.handlers.registerData(id)
  const hadBufferedExit = hasPreHandlerPtyExit(id)
  context.handlers.registerExit(id)
  if (!context.isCurrent(id)) {
    return
  }

  if (!hadBufferedExit) {
    admitTerminalNoticeLifetime(id)
  }
  if (options.cols && options.rows) {
    window.api.pty.resize(id, options.cols, options.rows, context.getCellSize?.())
  }
  options.callbacks.onConnect?.()
  options.callbacks.onStatus?.('shell')
}
