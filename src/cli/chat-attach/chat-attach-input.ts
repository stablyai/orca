export type ChatAttachInputEvent =
  | { type: 'char'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'enter'; alt: boolean }
  | { type: 'backspace' }
  | { type: 'tab' }
  | { type: 'space' }
  | { type: 'escape' }
  | { type: 'arrow'; dir: 'up' | 'down' | 'left' | 'right' }
  | { type: 'ctrl'; key: 'a' | 'c' | 'd' | 'e' | 'j' | 'q' | 'u' | 'w' }

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const MAX_CSI_LENGTH = 64
const ARROW_DIRS: Record<string, 'up' | 'down' | 'left' | 'right'> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left'
}
const CTRL_KEYS: Record<string, 'a' | 'c' | 'd' | 'e' | 'j' | 'q' | 'u' | 'w'> = {
  '\x01': 'a',
  '\x03': 'c',
  '\x04': 'd',
  '\x05': 'e',
  '\n': 'j',
  '\x11': 'q',
  '\x15': 'u',
  '\x17': 'w'
}

export function dropLastCodePoint(text: string): string {
  const chars = [...text]
  chars.pop()
  return chars.join('')
}

/** Applies a pure text-editing key event to composer text, or returns null if the event is not a text edit. */
export function applyComposerTextEdit(text: string, event: ChatAttachInputEvent): string | null {
  if (event.type === 'ctrl') {
    if (event.key === 'u') {
      return ''
    }
    if (event.key === 'w') {
      return text.replace(/\S+\s*$/, '')
    }
    if (event.key === 'j') {
      return `${text}\n`
    }
    return null
  }
  if (event.type === 'backspace') {
    return dropLastCodePoint(text)
  }
  if (event.type === 'space') {
    return `${text} `
  }
  if (event.type === 'char' || event.type === 'paste') {
    return text + event.text
  }
  return null
}

export type ComposerSlashCommand =
  | { kind: 'detach' }
  | { kind: 'stop' }
  | { kind: 'now-usage' }
  | { kind: 'send'; text: string; now: boolean }

export function parseComposerSubmit(draft: string, altEnter: boolean): ComposerSlashCommand {
  const trimmed = draft.trim()
  if (trimmed === '/detach' || trimmed === '/exit') {
    return { kind: 'detach' }
  }
  if (trimmed === '/stop') {
    return { kind: 'stop' }
  }
  if (/^\/now$/i.test(trimmed)) {
    return { kind: 'now-usage' }
  }
  const isNow = /^\/now\s+/i.test(trimmed)
  return {
    kind: 'send',
    text: isNow ? trimmed.replace(/^\/now\s+/i, '') : draft,
    now: altEnter || isNow
  }
}

export function createChatAttachInputParser(onEvent: (event: ChatAttachInputEvent) => void): {
  feed: (chunk: string) => void
  dispose: () => void
} {
  let buf = ''
  let inPaste = false
  let inOverflowCsi = false
  let pasteBuf = ''
  let escTimer: NodeJS.Timeout | null = null

  const clearEsc = (): void => {
    if (escTimer) {
      clearTimeout(escTimer)
      escTimer = null
    }
  }

  const processBuffer = (): void => {
    clearEsc()
    while (buf.length > 0) {
      if (inOverflowCsi) {
        let j = 0
        while (j < buf.length && /^[0-9:;<=>? -/]$/.test(buf[j])) {
          j += 1
        }
        if (j >= buf.length) {
          buf = ''
          return
        }
        // Consume terminating byte of the overflowing CSI sequence and resume normal parsing.
        buf = buf.slice(j + 1)
        inOverflowCsi = false
        continue
      }
      if (inPaste) {
        const end = buf.indexOf(PASTE_END)
        if (end === -1) {
          const keep = Math.min(buf.length, PASTE_END.length - 1)
          pasteBuf += buf.slice(0, buf.length - keep)
          buf = buf.slice(buf.length - keep)
          return
        }
        const text = (pasteBuf + buf.slice(0, end)).replace(/\r\n?/g, '\n')
        buf = buf.slice(end + PASTE_END.length)
        pasteBuf = ''
        inPaste = false
        if (text.length > 0) {
          onEvent({ type: 'paste', text })
        }
        continue
      }
      if (buf.startsWith(PASTE_START)) {
        buf = buf.slice(PASTE_START.length)
        inPaste = true
        pasteBuf = ''
        continue
      }
      if (buf[0] === '\x1b') {
        if (buf.length === 1) {
          escTimer = setTimeout(() => {
            escTimer = null
            if (buf === '\x1b') {
              buf = ''
              onEvent({ type: 'escape' })
            }
          }, 30)
          return
        }
        if (PASTE_START.startsWith(buf)) {
          return
        }
        const second = buf[1]
        if (second === '\r' || second === '\n') {
          buf = buf.slice(2)
          onEvent({ type: 'enter', alt: true })
          continue
        }
        if (second === '[') {
          let i = 2
          // ECMA-48 CSI: parameter bytes 0x30-0x3f, then intermediate bytes 0x20-0x2f, then final 0x40-0x7e.
          while (i < buf.length && /^[0-9:;<=>?]$/.test(buf[i])) {
            i += 1
          }
          const paramEnd = i
          while (i < buf.length && /^[ -/]$/.test(buf[i])) {
            i += 1
          }
          if (i >= buf.length) {
            if (buf.length < MAX_CSI_LENGTH) {
              return
            }
            // Drop overflowing CSI sequence across chunks until its final byte arrives.
            inOverflowCsi = true
            buf = ''
            return
          }
          const params = buf.slice(2, paramEnd)
          const intermediate = buf.slice(paramEnd, i)
          const code = buf[i]
          buf = buf.slice(i + 1)
          if (i < MAX_CSI_LENGTH && /^[@-~]$/.test(code) && intermediate.length === 0) {
            if (ARROW_DIRS[code] && params.length === 0) {
              onEvent({ type: 'arrow', dir: ARROW_DIRS[code] })
            } else if (
              code === 'u' &&
              (params === '13;2' || params === '13;3' || /^13;[23]:1$/.test(params))
            ) {
              onEvent({ type: 'enter', alt: true })
            }
          }
          continue
        }
        if (second === 'O') {
          if (buf.length < 3) {
            return
          }
          const dir = ARROW_DIRS[buf[2]]
          buf = buf.slice(3)
          if (dir) {
            onEvent({ type: 'arrow', dir })
          }
          continue
        }
        buf = buf.slice(2)
        continue
      }
      const cp = buf.codePointAt(0)!
      const ch = String.fromCodePoint(cp)
      buf = buf.slice(ch.length)
      if (ch === '\r') {
        if (buf[0] === '\n') {
          buf = buf.slice(1)
        }
        onEvent({ type: 'enter', alt: false })
      } else if (ch === '\x7f' || ch === '\x08') {
        onEvent({ type: 'backspace' })
      } else if (ch === '\t') {
        onEvent({ type: 'tab' })
      } else if (ch === ' ') {
        onEvent({ type: 'space' })
      } else if (CTRL_KEYS[ch]) {
        onEvent({ type: 'ctrl', key: CTRL_KEYS[ch] })
      } else if (cp >= 0x20) {
        onEvent({ type: 'char', text: ch })
      }
    }
  }

  return {
    feed: (chunk) => {
      buf += chunk
      processBuffer()
    },
    dispose: () => {
      clearEsc()
      buf = ''
      pasteBuf = ''
      inPaste = false
      inOverflowCsi = false
    }
  }
}
