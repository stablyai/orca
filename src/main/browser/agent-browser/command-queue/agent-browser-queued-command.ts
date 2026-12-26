import { BrowserError } from '../../browser-error'

export type QueuedCommand = {
  interrupted?: boolean
  execute: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

export function assertNotInterrupted(entry: QueuedCommand | undefined): void {
  if (entry?.interrupted) {
    throw new BrowserError('browser_dialog_opened', 'A dialog interrupted this command')
  }
}

export type EnqueueTargetedCommandOptions = {
  ensureSession?: boolean | 'popup'
  pageAction?: boolean
  signal?: AbortSignal
  /** Page actions report what they caused when an agent runs them. */
  reportEffects?: boolean
  // Agent or remote input must not raise the OS file picker. Upload catches the picker itself, and
  // actions without user activation cannot open one.
  blockFileChooser?: boolean
  // Text mutations must not fall back to a global tab from another worktree.
  requireScopedTarget?: boolean
  // Element arguments that may be snapshot refs.
  elements?: readonly (string | undefined)[]
  // Raw `exec` passthrough can legitimately carry helper options like `--human` before a ref.
  allowFlagElements?: boolean
}
