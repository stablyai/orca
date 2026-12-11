import { createContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { createNativeChatFileLinkHooks } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-hooks'
import type { NativeChatFileLinkExistence } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-existence'
import type { GitHubRepoReference } from '../../../../../src/shared/github/markdown/github-reference-links'
import type { ShareableFile } from '../../../platform/file-sharing/file-sharer-contract'

/** What a chat knows about its workspace for links in its text; absent outside chat. */
export type MobileMarkdownLinks = {
  /** Null until the workspace's folder is known; paths then link without a check. */
  fileLinks: NativeChatFileLinkExistence | null
  /** Where bare `#123` points; null leaves it text. */
  githubRepo: GitHubRepoReference | null
  /** Opens an agent's `item:<n>` link; null where no item can open, so the link stays words. */
  openItem: ((number: number) => void) | null
  /** Names a file link's target for the phone's share sheet; absent where a link can't be downloaded. */
  resolveShareableFile?: ((pathText: string) => Promise<ShareableFile>) | null
}

export const MobileMarkdownLinksContext = createContext<MobileMarkdownLinks | null>(null)

export const { useNativeChatFileLinkExistsFrom, useRecheckNativeChatFileLinksWhenSettled } =
  createNativeChatFileLinkHooks({ useEffect, useMemo, useRef, useSyncExternalStore })
