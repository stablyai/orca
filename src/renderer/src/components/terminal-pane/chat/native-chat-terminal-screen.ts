import type { Terminal } from '@xterm/xterm'
import type { NativeChatTerminalScreen } from '@/components/native-chat/native-chat-view-types'

export function nativeChatTerminalScreen(
  terminal: Pick<Terminal, 'rows' | 'buffer' | 'onWriteParsed' | 'onResize'>
): NativeChatTerminalScreen {
  return {
    read: () => {
      const buffer = terminal.buffer.active
      // Cells, not serialized escapes: a TUI skips gaps with cursor moves, which would join the words.
      return Array.from(
        { length: terminal.rows },
        (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? ''
      ).join('\n')
    },
    subscribe: (onChange) => {
      const subscriptions = [terminal.onWriteParsed(onChange), terminal.onResize(onChange)]
      return () => subscriptions.forEach((subscription) => subscription.dispose())
    }
  }
}
