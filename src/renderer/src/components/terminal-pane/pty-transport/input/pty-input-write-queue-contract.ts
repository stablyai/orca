import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'

export const TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS = 4096
export const PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLIES = 64
export const PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLY_CODE_UNITS =
  TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS

export type PendingPtyInputWrite = {
  sequence: number
  /** Renderer capture identity, separate from this queue's internal ordering number. */
  captureSequence?: number
  id: string
  text: string
  replyOnly: boolean
  inputKind: TerminalInputKind
  resolveAccepted: ((accepted: boolean) => void) | undefined
  tooLarge: boolean | Promise<boolean>
  chunks?: Iterator<string>
  nextChunk?: string
}

export type PtyInputWriteQueue = {
  enqueue: (
    id: string,
    data: string,
    inputKind: TerminalInputKind,
    captureSequence?: number
  ) => boolean
  enqueueQueryReply: (id: string, data: string) => boolean
  enqueueAccepted: (
    id: string,
    data: string,
    inputKind: TerminalInputKind,
    captureSequence?: number
  ) => Promise<boolean>
  waitForDrain: () => Promise<void>
  clear: () => void
}

export type PtyInputWriteQueueDeps = {
  isWritable: (id: string) => boolean
  write: (id: string, data: string, inputKind: TerminalInputKind, captureSequence?: number) => void
  writeAccepted?: (
    id: string,
    data: string,
    inputKind: TerminalInputKind,
    captureSequence?: number
  ) => Promise<boolean>
  yieldBetweenWrites?: () => Promise<void>
  onDrainFailure?: (id: string) => void
}

export function isCoalesciblePtyInput(input: PendingPtyInputWrite): boolean {
  return (
    input.text.length <= TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS &&
    !input.replyOnly &&
    !input.resolveAccepted
  )
}
