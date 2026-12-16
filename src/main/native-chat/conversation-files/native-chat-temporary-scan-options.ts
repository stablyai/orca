import type { TemporaryCheckoutCursor } from './native-chat-temporary-checkouts.ts'

export type ChatTemporaryEntry = {
  path: string
  reason:
    | 'idle'
    | 'chat-removed'
    | 'recent'
    | 'git'
    | 'unreadable'
    | 'generated-output'
    | 'active'
    | 'unverified'
  sessionKey?: string
  checkoutPath?: string
  generatedOutputs?: { path: string; checkoutPath: string }[]
}

export type ChatTemporaryOptions = {
  ageCursor?: { agedAfter?: string }
  now?: number
  signal?: AbortSignal
  onIncomplete?: () => void
  onReclaimed?: (path: string) => void
  onFailure?: (path: string, error: unknown) => void
  stopSelecting?: () => boolean
  discardGeneratedOutputs?: boolean
  generatedOnly?: boolean
  sessionKeys?: ReadonlySet<string>
  checkoutCursor?: Map<string, TemporaryCheckoutCursor>
  canRemoveGeneratedOutput?: (
    sessionKey: string,
    checkoutPath: string,
    outputPath: string
  ) => boolean | null | Promise<boolean | null>
  expireGitSandboxes?: boolean
  retentionMs?: number
  scope?: 'temporary' | 'scratch-generated'
  canRemoveSession?: (
    sessionKey: string,
    currentPath?: string
  ) => boolean | null | Promise<boolean | null>
  isGeneratedOutput?: (checkoutPath: string, outputPath: string) => Promise<boolean>
  /** Folder names of retained chats; null means the roster cannot be trusted. */
  listHeld?: () => ReadonlySet<string> | null
  /** Kept between sweeps so a large entry found worth keeping is not walked again before its
   *  verdict can expire. */
  recentUntil?: Map<string, number>
}
