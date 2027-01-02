type TypingRun = { kind: string; caret: number }
type NoteTextInput = { text: string; caret: number; kind: string }
/** `tail`: how much text lies after the change, so the caret can go right behind it. */
type NoteTextStep = { text: string; tail: number }

function continuesRun(run: TypingRun | null, from: string, to: NoteTextInput): boolean {
  if (run?.kind !== to.kind) {
    return false
  }
  const { text, caret, kind } = to
  if (kind === 'insertText') {
    return caret > run.caret && text.slice(0, run.caret) + text.slice(caret) === from
  }
  if (kind === 'deleteContentBackward' || kind === 'deleteContentForward') {
    const end = caret + from.length - text.length
    return (
      (run.caret === caret || run.caret === end) && from.slice(0, caret) + from.slice(end) === text
    )
  }
  return kind === 'composition'
}

/** The open note's own typing steps. Chromium's undo history is the whole page's, so once the note
 *  ran out of steps there, undo would change the message box. */
export function createNativeChatNoteTextHistory() {
  let past: NoteTextStep[] = []
  let future: NoteTextStep[] = []
  let text = ''
  let run: TypingRun | null = null
  // An annotation step can put other words in the field: typing before it no longer applies.
  const follow = (shown: string): void => {
    if (shown !== text) {
      past = []
      future = []
      text = shown
      run = null
    }
  }
  return {
    /** One step per typing run, deletion run, composition or other input. */
    record: (shown: string, input: NoteTextInput): void => {
      follow(shown)
      const tail = input.text.length - input.caret
      const before = continuesRun(run, text, input) ? past.pop() : undefined
      past.push({ text: before?.text ?? text, tail })
      future = []
      text = input.text
      run = { kind: input.kind, caret: input.caret }
    },
    endRun: (): void => {
      run = null
    },
    canRedo: (): boolean => future.length > 0,
    /** The words one step away, or null when the note has none left. */
    step: (direction: 'undo' | 'redo', shown: string): { text: string; caret: number } | null => {
      follow(shown)
      run = null
      const [from, to] = direction === 'undo' ? [past, future] : [future, past]
      let target = from.pop()
      // A cancelled composition left the text as it was.
      while (target?.text === text) {
        target = from.pop()
      }
      if (!target) {
        return null
      }
      to.push({ text, tail: target.tail })
      text = target.text
      return { text, caret: Math.max(0, text.length - target.tail) }
    }
  }
}
