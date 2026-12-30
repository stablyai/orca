import { describe, expect, it, vi } from 'vitest'
import { createNativeChatFileHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { linkNativeChatFilePaths } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { parseMobileMarkdownTree } from '../../../components/markdown/parsing/mobile-markdown-tree'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { collectKnownWorkspaceRoots } from './known-workspace-roots'
import { createMobileNativeChatFileLinkExistence } from './use-mobile-native-chat-markdown-links'

type SendRequest = UnvalidatedRpcRequestPort['sendRequest']

function collectLinkUrls(node: unknown): string[] {
  if (!node || typeof node !== 'object') {
    return []
  }
  const urls: string[] = []
  if ('type' in node && node.type === 'link' && 'url' in node && typeof node.url === 'string') {
    urls.push(node.url)
  }
  if ('children' in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      urls.push(...collectLinkUrls(child))
    }
  }
  return urls
}

describe('createMobileNativeChatFileLinkExistence workspace root links', () => {
  it('matches Windows and WSL workspace roots and isolates SSH execution hosts', () => {
    const sendRequest = vi.fn<SendRequest>(async (method) => {
      throw new Error(`unexpected RPC: ${method}`)
    })

    const worktrees = [
      { path: 'C:\\Users\\Alice\\repos\\wt-b', hostId: 'local' },
      { path: '\\\\wsl$\\Ubuntu\\home\\alice\\wt-wsl', hostId: 'local' },
      { path: '/home/alice/repos/ssh-only', hostId: 'ssh:box-1' }
    ]

    const localExistence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-a',
      'C:\\Users\\Alice\\repos\\wt-a',
      null,
      'local',
      collectKnownWorkspaceRoots(worktrees, 'local')
    )
    const localWatcher = localExistence.watch()
    const unsubLocal = localWatcher.subscribe(() => {})

    const localMarkdown =
      'Windows c:/users/alice/repos/wt-b and WSL `\\\\wsl.localhost\\Ubuntu\\home\\alice\\wt-wsl` and other host /home/alice/repos/ssh-only'
    const localTree = parseMobileMarkdownTree(localMarkdown, false, true)
    linkNativeChatFilePaths(localTree, localWatcher.getSnapshot().check)

    expect(collectLinkUrls(localTree)).toEqual([
      createNativeChatFileHref('c:/users/alice/repos/wt-b'),
      createNativeChatFileHref('\\\\wsl.localhost\\Ubuntu\\home\\alice\\wt-wsl')
    ])
    unsubLocal()

    const sshExistence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-ssh-a',
      '/home/alice/repos/ssh-a',
      null,
      'ssh:box-1',
      collectKnownWorkspaceRoots(worktrees, 'ssh:box-1')
    )
    const sshWatcher = sshExistence.watch()
    const unsubSsh = sshWatcher.subscribe(() => {})

    const sshMarkdown =
      'SSH /home/alice/repos/ssh-only, local C:\\Users\\Alice\\repos\\wt-b, and tilde ~/repos/ssh-only'
    const sshTree = parseMobileMarkdownTree(sshMarkdown, false, true)
    linkNativeChatFilePaths(sshTree, sshWatcher.getSnapshot().check)

    expect(collectLinkUrls(sshTree)).toEqual([
      createNativeChatFileHref('/home/alice/repos/ssh-only')
    ])
    unsubSsh()
  })
})
