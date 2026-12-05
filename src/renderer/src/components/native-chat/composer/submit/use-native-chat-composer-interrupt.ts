import { useCallback } from 'react'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import type { NativeChatResolvedTarget } from './native-chat-composer-target'

// Write ESC through the PTY path so existing input observers infer interrupt intent just as for xterm.
const ESC = '\x1b'

/** Use structured Stop for a running turn; otherwise send the TUI’s ESC interrupt. */
export function useNativeChatComposerInterrupt(args: {
  /** A prompt card owns the input: Escape must not reach the agent as Deny. */
  inert?: boolean
  cancelPendingSends: () => void
  /** onStop applies even before the transcript reports the turn, e.g. while it loads. */
  mayStop: boolean
  onStop?: () => void
  resolveTarget: () => NativeChatResolvedTarget | null
}): (() => void) | undefined {
  const { inert, cancelPendingSends, mayStop, onStop, resolveTarget } = args
  const interrupt = useCallback(() => {
    cancelPendingSends()
    if (mayStop && onStop) {
      onStop()
      return
    }
    const target = resolveTarget()
    if (target) {
      sendRuntimePtyInput(target.ptyId, ESC, 'driving')
    }
  }, [cancelPendingSends, mayStop, onStop, resolveTarget])
  return inert ? undefined : interrupt
}
