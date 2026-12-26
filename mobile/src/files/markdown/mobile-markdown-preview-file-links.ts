import { useMemo } from 'react'
import { PATH_EXISTENCE_BATCH_MAX } from '../../../../src/shared/file-access/path-existence-batch'
import {
  createNativeChatFileLinkChecker,
  type NativeChatFileLinkExistence
} from '../../../../src/shared/native-chat/file-access/native-chat-file-link-existence'
import { isFilePathCodeSpan } from '../../components/markdown/links/markdown-file-path-detection'
import {
  useRecheckNativeChatFileLinksWhenSettled,
  type MobileMarkdownLinks
} from '../../components/markdown/links/mobile-markdown-links-context'
import { createMobileWorkspacePathsExist } from '../../session/native-chat/links/use-mobile-native-chat-markdown-links'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { mobileMarkdownLinkFolder, mobileMarkdownWorkspaceFile } from './mobile-markdown-file-link'

// Why: a generated document can name thousands of paths; those past the cap stay plain.
const MAX_CHECKED_PATHS = 8 * PATH_EXISTENCE_BATCH_MAX

/** Paths in a previewed document link once its host confirms the workspace file a tap opens. Paths
 *  one render finds go to the host together, and answers last while the document is open. Null
 *  where nothing can be checked (a terminal file) or the viewer may not ask (a shared bot's
 *  folder): the phone's own detector stays. */
export function createMobileMarkdownPreviewFileLinks(
  client: UnvalidatedRpcRequestPort,
  params: Pick<MobileFilePreviewRouteParams, 'worktreeId' | 'relativePath' | 'source' | 'confined'>
): NativeChatFileLinkExistence | null {
  const folder = mobileMarkdownLinkFolder(params)
  if (folder === null || params.confined === '1') {
    return null
  }
  const hostPaths = createMobileWorkspacePathsExist(client)
  const checkedPaths = new Set<string>()
  let asked: Promise<boolean>[] = []
  let askedSettled: Promise<unknown> | null = null
  // Why: every refresh relinks the whole document, so the answers one render asked for land together.
  const settleAsked = (answer: Promise<boolean>): Promise<unknown> => {
    asked.push(answer)
    askedSettled ??= Promise.resolve().then(() => {
      const answers = asked
      asked = []
      askedSettled = null
      return Promise.allSettled(answers)
    })
    return askedSettled
  }
  return createNativeChatFileLinkChecker<string>({
    lookup: (link) => {
      // A file: URI's decoded path may hold spaces or no extension; the URI itself is what links.
      const isFileUri = /^file:\//i.test(link.displayText)
      if (!isFilePathCodeSpan(isFileUri ? link.displayText : link.pathText)) {
        return { kind: 'plain' }
      }
      const relativePath = mobileMarkdownWorkspaceFile(folder, link.pathText)
      // Why: the host checks only its workspace; other paths link as the old detector linked them.
      if (relativePath === null || !hostPaths.checks()) {
        return { kind: 'linked' }
      }
      if (!checkedPaths.has(relativePath)) {
        if (checkedPaths.size >= MAX_CHECKED_PATHS) {
          return { kind: 'plain' }
        }
        checkedPaths.add(relativePath)
      }
      return { kind: 'ask', key: relativePath, target: relativePath }
    },
    // Why: `lookup` already applied the old detector, so a host that refuses the check links the path.
    ask: async (relativePath) => {
      const answer = hostPaths.ask(params.worktreeId, relativePath)
      await settleAsked(answer)
      return (await answer) || !hostPaths.checks()
    }
  })
}

/** A Markdown preview's links: host-checked file paths, no `#123` or item links. */
export function useMobileMarkdownPreviewLinks(
  client: UnvalidatedRpcRequestPort | null | undefined,
  linkParams: MobileFilePreviewRouteParams | null,
  connected: boolean
): MobileMarkdownLinks {
  const worktreeId = linkParams?.worktreeId
  const relativePath = linkParams?.relativePath
  const source = linkParams?.source
  const confined = linkParams?.confined
  // Keyed by what a link resolves from: a new params object for the same document keeps its answers.
  const fileLinks = useMemo(
    () =>
      client && worktreeId !== undefined
        ? createMobileMarkdownPreviewFileLinks(client, {
            worktreeId,
            relativePath,
            source,
            confined
          })
        : null,
    [client, worktreeId, relativePath, source, confined]
  )
  // Why: answers missed while the host was unreachable stay plain until something asks again.
  useRecheckNativeChatFileLinksWhenSettled(fileLinks, !connected)
  return useMemo(() => ({ fileLinks, githubRepo: null, openItem: null }), [fileLinks])
}
