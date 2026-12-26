import { createContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { createNativeChatFileLinkHooks } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-hooks'
import type { NativeChatFileLinkExistence } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-existence'
import type { GitHubRepoReference } from '../../../../../src/shared/github/markdown/github-reference-links'

/** What a chat or file preview knows about its workspace for links in its text; absent elsewhere. */
export type MobileMarkdownLinks = {
  /** Null until the workspace's folder is known; paths then link without a check. */
  fileLinks: NativeChatFileLinkExistence | null
  /** Confirms the paths the phone's own detector finds; without it they link unchecked. */
  detectedFileLinks?: NativeChatFileLinkExistence | null
  /** Where bare `#123` points; `qualified-only` links just `owner/repo#123`; null links neither. */
  githubRepo: GitHubRepoReference | 'qualified-only' | null
  /** Opens an agent's `item:<n>` link; null where no item can open, so the link stays words. */
  openItem: ((number: number) => void) | null
  /** A path in the chat's text as its workspace names it; null outside the workspace. */
  workspaceRelativePath?: (path: string) => string | null
}

export const MobileMarkdownLinksContext = createContext<MobileMarkdownLinks | null>(null)

export const { useNativeChatFileLinkExistsFrom, useRecheckNativeChatFileLinksWhenSettled } =
  createNativeChatFileLinkHooks({ useEffect, useMemo, useRef, useSyncExternalStore })
