import type { Terminal } from '@xterm/xterm'
import type { ClipboardPasteContent } from '../../../../../../shared/clipboard/clipboard-paste-content'
import { isXtermHoverMotionReport } from '../pointer/terminal-pointer-input-sequences'
import { pasteTerminalText, typeTerminalPaste } from './terminal-bracketed-paste'
import type { TerminalPasteTextOptions } from './terminal-paste-model'
import { isTerminalPanePasteFocusCurrent } from './terminal-paste-target-state'

const INTERRUPT_INPUT = '\x03'
const LOCAL_PATH_HOLD_MS = 1_000

type PendingPaste = {
  onTurn: (() => void) | null
  cancelled: boolean
  isShellCurrent: () => boolean
}
type HeldInput = { send: () => void }
type InputQueue = (PendingPaste | HeldInput)[]

let sourceIsSlow = false
// Empty unless a macOS clipboard source has just been slow.
const queues = new Map<object, InputQueue>()
let terminalWritingPaste: object | null = null

export function noteClipboardSource(content: ClipboardPasteContent): void {
  sourceIsSlow = content.sourceIsSlow === true
}

export type SlowSourcePaste = {
  read: (
    readViaHelper: () => Promise<ClipboardPasteContent>,
    uploadsPaths: boolean
  ) => Promise<ClipboardPasteContent>
  /** Null when the user moved on during the wait: the paste still belongs to its own terminal. */
  focusAtDispatch: () => Element | null
  write: (text: string, options?: TerminalPasteTextOptions) => void
  end: () => void
}

/** Null, leaving the ordinary paste untouched, unless recent clipboard reads were slow. */
export function beginSlowSourcePaste(
  pane: { terminal: Terminal; container: Element },
  getPtyId: () => string | null
): SlowSourcePaste | null {
  if (!sourceIsSlow) {
    return null
  }
  const { terminal } = pane
  const ptyId = getPtyId()
  const paste: PendingPaste = {
    onTurn: null,
    cancelled: false,
    isShellCurrent: () => ptyId === null || getPtyId() === ptyId
  }
  const queue = queues.get(terminal) ?? []
  queues.set(terminal, queue)
  queue.push(paste)
  let focus = document.activeElement
  const end = (): void => {
    const index = queue.indexOf(paste)
    if (index !== -1) {
      queue.splice(index, 1)
      drain(terminal, queue)
    }
  }
  return {
    read: async (readViaHelper, uploadsPaths) => {
      const content = await readViaHelper()
      if (!paste.cancelled && queue[0] !== paste) {
        await new Promise<void>((resolve) => {
          paste.onTurn = resolve
        })
      }
      if (paste.cancelled || !paste.isShellCurrent()) {
        return { text: '', filePaths: [], linkHtml: '', hasImage: false, nothingElseToPaste: true }
      }
      const focusIsCurrent = isTerminalPanePasteFocusCurrent({
        requireSameFocusedElement: true,
        activeElementAtDispatch: focus,
        paneContainer: pane.container
      })
      if (!focusIsCurrent && pane.container.contains(focus)) {
        focus = null
      }
      if (!content.text || content.filePaths.length > 0) {
        // A path is typed once its file is ready, but an upload must not hold the keyboard.
        setTimeout(end, uploadsPaths ? 0 : LOCAL_PATH_HOLD_MS)
      }
      return content
    },
    focusAtDispatch: () => focus,
    write: (text, options) => {
      terminalWritingPaste = terminal
      try {
        pasteTerminalText(terminal, text, options, (pasted) => typeTerminalPaste(terminal, pasted))
      } finally {
        terminalWritingPaste = null
      }
    },
    end
  }
}

/** The input method's text comes after the paste, so the paste must not end what it is composing. */
export function isWritingSlowSourcePaste(terminal: object): boolean {
  return terminalWritingPaste === terminal
}

export function isAwaitingSlowSource(terminal: object): boolean {
  return queues.has(terminal)
}

/** True when `send` was queued behind a paste that is still waiting for its clipboard source. */
export function holdInputBehindPaste(terminal: object, data: string, send: () => void): boolean {
  const queue = queues.get(terminal)
  if (!queue || terminalWritingPaste === terminal) {
    return false
  }
  const isForNewShell = queue.some((entry) => 'isShellCurrent' in entry && !entry.isShellCurrent())
  if (data !== INTERRUPT_INPUT && !isForNewShell) {
    if (!isXtermHoverMotionReport(data)) {
      queue.push({ send })
    }
    return true
  }
  // Ctrl+C abandons the line, and a new shell never saw it: nothing still waiting may follow.
  queues.delete(terminal)
  for (const entry of queue.splice(0)) {
    if ('isShellCurrent' in entry) {
      entry.cancelled = true
      entry.onTurn?.()
    }
  }
  return false
}

function drain(terminal: object, queue: InputQueue): void {
  for (let head = queue[0]; head; head = queue[0]) {
    if ('isShellCurrent' in head) {
      head.onTurn?.()
      return
    }
    queue.shift()
    try {
      head.send()
    } catch (error) {
      console.error('[terminal-paste] held input failed', error)
    }
  }
  if (queues.get(terminal) === queue) {
    queues.delete(terminal)
  }
}
