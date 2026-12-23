import { createContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { createNativeChatFileLinkHooks } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-hooks'
import type { NativeChatFileLinkExistence } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-existence'
import type { GitHubRepoReference } from '../../../../../src/shared/github/markdown/github-reference-links'

/** What a chat knows about its workspace for links in its text; absent outside chat. */
export type MobileMarkdownLinks = {
  /** Null until the workspace's folder is known; paths then link without a check. */
  fileLinks: NativeChatFileLinkExistence | null
  /** Where bare `#123` points; null leaves it text. */
  githubRepo: GitHubRepoReference | null
  /** Opens an agent's `item:<n>` link; null where no item can open, so the link stays words. */
  openItem: ((number: number) => void) | null
  /** A path in the chat's text as its workspace names it; null outside the workspace. */
  workspaceRelativePath?: (path: string) => string | null
}

export const MobileMarkdownLinksContext = createContext<MobileMarkdownLinks | null>(null)

export const { useNativeChatFileLinkExistsFrom, useRecheckNativeChatFileLinksWhenSettled } =
  createNativeChatFileLinkHooks({ useEffect, useMemo, useRef, useSyncExternalStore })
