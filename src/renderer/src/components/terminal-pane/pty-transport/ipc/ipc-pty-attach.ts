import type { PtyCellSize } from '../../../../../../shared/terminal/pty/pty-cell-size'
import { admitTerminalNoticeLifetime } from '../../provider-notices/terminal-notice-lifetime'
import { hasPreHandlerPtyExit } from '../delivery/pty-pre-handler-buffer'
import { RELEASE_SYNCHRONIZED_OUTPUT } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { ensurePtyDispatcher, getEagerPtyBufferHandle } from '../delivery/pty-dispatcher'
import {
  hasTerminalDisplayContent,
  trimIncompleteTerminalControlTail
} from '../output/terminal-output-visibility'
import type { createPtyOutputProcessor } from '../output/pty-output-processor'
import type { IpcPtySessionHandlers } from './ipc-pty-session-handlers'
import { getRememberedLocalPtyEffectiveShell } from './local-pty-effective-shell'
import type { PtyTransport } from '../pty-transport-types'

type PtyAttachOptions = Parameters<PtyTransport['attach']>[0]

type IpcPtyAttachContext = {
  getCellSize?: () => PtyCellSize | undefined
  handlers: IpcPtySessionHandlers
  outputProcessor: ReturnType<typeof createPtyOutputProcessor>
  isDestroyed: () => boolean
  bind: (id: string) => void
  noteEffectiveShell?: (shell: string) => void
  isCurrent: (id: string) => boolean
  setCallbacks: (callbacks: PtyAttachOptions['callbacks']) => void
  setSuppressAttentionEvents: (value: boolean) => void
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
  replayEagerPtyBuffer(options, context)
  if (options.cols && options.rows) {
    window.api.pty.resize(id, options.cols, options.rows, context.getCellSize?.())
  }
  options.callbacks.onConnect?.()
  options.callbacks.onStatus?.('shell')
}

function replayEagerPtyBuffer(options: PtyAttachOptions, context: IpcPtyAttachContext): void {
  const bufferHandle = getEagerPtyBufferHandle(options.existingPtyId)
  if (!bufferHandle) {
    return
  }
  const buffered = bufferHandle.flush()
  if (buffered) {
    const replayData = trimIncompleteTerminalControlTail(buffered)
    const shouldClearBeforeReplay =
      !options.isAlternateScreen && hasTerminalDisplayContent(replayData)
    if (shouldClearBeforeReplay && !options.callbacks.onReplayData) {
      // Release synchronized output: trimming can drop its closing sequence, and clearing the screen does not reset the mode.
      options.callbacks.onData?.(`${RELEASE_SYNCHRONIZED_OUTPUT}\x1b[2J\x1b[3J\x1b[H`)
    }

    context.setSuppressAttentionEvents(true)
    try {
      context.outputProcessor.processData(replayData, options.callbacks, {
        replayingBufferedData: true,
        suppressAttentionEvents: true,
        clearBeforeReplay: shouldClearBeforeReplay
      })
    } finally {
      context.outputProcessor.flushPendingSideEffects()
      context.setSuppressAttentionEvents(false)
      context.outputProcessor.clearStaleTitleTimer()
      context.outputProcessor.resetBellDetector()
    }
  }
  bufferHandle.dispose()
}
