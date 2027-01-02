import { createContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { createNativeChatFileLinkHooks } from '#shared/native-chat/file-access/native-chat-file-link-hooks'
import type { NativeChatFileLinkExistence } from '#shared/native-chat/file-access/native-chat-file-link-existence'
import type { FileLinkExists } from '#shared/native-chat/file-access/native-chat-file-link-tree'
import type { BotWorkTopic } from '#shared/bots/settings/bot-work-intro'
import type { GitHubRepoReference } from '#shared/github/markdown/github-reference-links'

export type MobileFileLinkExistence = NativeChatFileLinkExistence & {
  /** Paths linked only by unverified heuristic fallback (outside workspace or older host). */
  isUnverifiedFallback?: FileLinkExists
}

/** What a chat or file preview knows about its workspace for links in its text; absent elsewhere. */
export type MobileMarkdownLinks = {
  /** Null until the workspace's folder is known; paths then link without a check. */
  fileLinks: MobileFileLinkExistence | null
  /** Confirms the paths the phone's own detector finds; without it they link unchecked. */
  detectedFileLinks?: NativeChatFileLinkExistence | null
  /** Where bare `#123` points; `qualified-only` links just `owner/repo#123`; null links neither. */
  githubRepo: GitHubRepoReference | 'qualified-only' | null
  /** Opens an agent's `item:<n>` link; null where no item can open, so the link stays words. */
  openItem: ((number: number) => void) | null
  /** Opens the chat's bot's settings, for Orca's own link to them; absent likewise. */
  openBotSettings?: ((topic: BotWorkTopic) => void) | null
}

export const MobileMarkdownLinksContext = createContext<MobileMarkdownLinks | null>(null)

export const { useNativeChatFileLinkExistsFrom, useRecheckNativeChatFileLinksWhenSettled } =
  createNativeChatFileLinkHooks({ useEffect, useMemo, useRef, useSyncExternalStore })
