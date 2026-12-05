import { describe, expect, it, vi } from 'vitest'
import { createNativeChatFileHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { linkNativeChatFilePaths } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { parseMobileMarkdownTree } from '../../../components/markdown/parsing/mobile-markdown-tree'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { createMobileNativeChatFileLinkExistence } from './use-mobile-native-chat-markdown-links'

type SendRequest = UnvalidatedRpcRequestPort['sendRequest']

function ok(result: unknown): RpcResponse {
  return { id: 'req-1', ok: true, result }
}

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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('createMobileNativeChatFileLinkExistence workspace root links', () => {
  it('links bare POSIX workspace roots in plain text and code spans without linkifying non-workspace paths', async () => {
    const sendRequest = vi.fn<SendRequest>(async (method) => {
      if (method === 'worktree.ps') {
        return ok({
          worktrees: [
            { worktreeId: 'wt-a', path: '/Users/alice/repos/wt-a', hostId: 'local' },
            { worktreeId: 'wt-b', path: '/Users/alice/repos/wt-b', hostId: 'local' },
            { worktreeId: 'wt-nested', path: '/Users/alice/repos/wt-a/nested-wt', hostId: 'local' }
          ]
        })
      }
      if (method === 'files.pathsExist') {
        return ok([{ exists: false }])
      }
      throw new Error(`unexpected RPC: ${method}`)
    })

    const existence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-a',
      '/Users/alice/repos/wt-a',
      null,
      'local'
    )
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})

    const markdown =
      'Open /Users/alice/repos/wt-b, `/Users/alice/repos/wt-b/`, or /Users/alice/repos/wt-a/nested-wt/ — not /Users/alice/repos/wt-a/src/, /api/v1/users, `/usr/local/bin`, yes/no, or /help.'
    const firstTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(firstTree, watcher.getSnapshot().check)
    await flushMicrotasks()

    const resolvedTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(resolvedTree, watcher.getSnapshot().check)

    expect(collectLinkUrls(resolvedTree)).toEqual([
      createNativeChatFileHref('/Users/alice/repos/wt-b'),
      createNativeChatFileHref('/Users/alice/repos/wt-b/'),
      createNativeChatFileHref('/Users/alice/repos/wt-a/nested-wt/')
    ])
    // All candidate outside/trailing-slash paths share one worktree.ps read per generation.
    expect(sendRequest.mock.calls.filter(([method]) => method === 'worktree.ps')).toHaveLength(1)
    unsubscribe()
  })

  it('matches Windows and WSL workspace roots and isolates SSH execution hosts', async () => {
    const sendRequest = vi.fn<SendRequest>(async (method) => {
      if (method === 'worktree.ps') {
        return ok({
          worktrees: [
            { worktreeId: 'wt-win', path: 'C:\\Users\\Alice\\repos\\wt-b', hostId: 'local' },
            {
              worktreeId: 'wt-wsl',
              path: '\\\\wsl$\\Ubuntu\\home\\alice\\wt-wsl',
              hostId: 'local'
            },
            { worktreeId: 'wt-ssh', path: '/home/alice/repos/ssh-only', hostId: 'ssh:box-1' }
          ]
        })
      }
      throw new Error(`unexpected RPC: ${method}`)
    })

    const localExistence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-a',
      'C:\\Users\\Alice\\repos\\wt-a',
      null,
      'local'
    )
    const localWatcher = localExistence.watch()
    const unsubLocal = localWatcher.subscribe(() => {})

    const localMarkdown =
      'Windows c:/users/alice/repos/wt-b and WSL `\\\\wsl.localhost\\Ubuntu\\home\\alice\\wt-wsl` and other host /home/alice/repos/ssh-only'
    const firstLocalTree = parseMobileMarkdownTree(localMarkdown, false, true)
    linkNativeChatFilePaths(firstLocalTree, localWatcher.getSnapshot().check)
    await flushMicrotasks()

    const resolvedLocalTree = parseMobileMarkdownTree(localMarkdown, false, true)
    linkNativeChatFilePaths(resolvedLocalTree, localWatcher.getSnapshot().check)

    expect(collectLinkUrls(resolvedLocalTree)).toEqual([
      createNativeChatFileHref('c:/users/alice/repos/wt-b'),
      createNativeChatFileHref('\\\\wsl.localhost\\Ubuntu\\home\\alice\\wt-wsl')
    ])
    unsubLocal()

    const sshExistence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-ssh-a',
      '/home/alice/repos/ssh-a',
      null,
      'ssh:box-1'
    )
    const sshWatcher = sshExistence.watch()
    const unsubSsh = sshWatcher.subscribe(() => {})

    const sshMarkdown =
      'SSH /home/alice/repos/ssh-only, local C:\\Users\\Alice\\repos\\wt-b, and tilde ~/repos/ssh-only'
    const firstSshTree = parseMobileMarkdownTree(sshMarkdown, false, true)
    linkNativeChatFilePaths(firstSshTree, sshWatcher.getSnapshot().check)
    await flushMicrotasks()

    const resolvedSshTree = parseMobileMarkdownTree(sshMarkdown, false, true)
    linkNativeChatFilePaths(resolvedSshTree, sshWatcher.getSnapshot().check)

    expect(collectLinkUrls(resolvedSshTree)).toEqual([
      createNativeChatFileHref('/home/alice/repos/ssh-only')
    ])
    unsubSsh()
  })

  it('re-reads registered workspace roots on recheck so newly created workspaces become tappable', async () => {
    let created = false
    const sendRequest = vi.fn<SendRequest>(async (method) => {
      if (method === 'worktree.ps') {
        return ok({
          worktrees: created
            ? [{ worktreeId: 'wt-new', path: '/Users/alice/repos/wt-new', hostId: 'local' }]
            : []
        })
      }
      throw new Error(`unexpected RPC: ${method}`)
    })

    const existence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-a',
      '/Users/alice/repos/wt-a',
      null,
      'local'
    )
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})

    const markdown = 'Created /Users/alice/repos/wt-new'
    const initialTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(initialTree, watcher.getSnapshot().check)
    await flushMicrotasks()

    const beforeTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(beforeTree, watcher.getSnapshot().check)
    expect(collectLinkUrls(beforeTree)).toEqual([])

    created = true
    existence.recheck()
    await flushMicrotasks()

    const afterTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(afterTree, watcher.getSnapshot().check)
    expect(collectLinkUrls(afterTree)).toEqual([
      createNativeChatFileHref('/Users/alice/repos/wt-new')
    ])
    unsubscribe()
  })
})
