import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createNativeChatFileHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { linkNativeChatFilePaths } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { parseMobileMarkdownTree } from '../../../components/markdown/parsing/mobile-markdown-tree'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { collectKnownWorkspaceRoots } from './known-workspace-roots'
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

describe('createMobileNativeChatFileLinkExistence workspace root links', () => {
  it('links bare POSIX workspace roots from cached roots without linkifying non-workspace paths', () => {
    const sendRequest = vi.fn<SendRequest>(async (method) => {
      if (method === 'files.pathsExist') {
        return ok([{ exists: false }])
      }
      throw new Error(`unexpected RPC: ${method}`)
    })

    const knownRoots = collectKnownWorkspaceRoots(
      [
        { path: undefined, hostId: 'local' },
        { path: '/Users/alice/repos/wt-a', hostId: 'local' },
        { path: '/Users/alice/repos/wt-b', hostId: 'local' },
        { path: '/Users/alice/repos/wt-a/nested-wt', hostId: 'local' }
      ],
      'local'
    )
    const existence = createMobileNativeChatFileLinkExistence(
      { sendRequest },
      'wt-a',
      '/Users/alice/repos/wt-a',
      null,
      'local',
      knownRoots
    )
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})

    const markdown =
      'Open /Users/alice/repos/wt-b, `/Users/alice/repos/wt-b/`, or /Users/alice/repos/wt-a/nested-wt/ — not /Users/alice/repos/wt-a/src/, /api/v1/users, `/usr/local/bin`, yes/no, or /help.'
    const tree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(tree, watcher.getSnapshot().check)

    expect(collectLinkUrls(tree)).toEqual([
      createNativeChatFileHref('/Users/alice/repos/wt-b'),
      createNativeChatFileHref('/Users/alice/repos/wt-b/'),
      createNativeChatFileHref('/Users/alice/repos/wt-a/nested-wt/')
    ])
    unsubscribe()
  })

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

  it('updates known workspace roots in place without dropping cached workspace file answers', async () => {
    const sendRequest = vi.fn<SendRequest>(async (method, params) => {
      if (method === 'files.pathsExist') {
        const { relativePaths } = z.object({ relativePaths: z.array(z.string()) }).parse(params)
        return ok(relativePaths.map((path) => ({ exists: path === 'src/app.ts' })))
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
    let notifications = 0
    const unsubscribe = watcher.subscribe(() => {
      notifications += 1
    })

    const markdown = 'See src/app.ts and /Users/alice/repos/wt-new'
    const firstTree = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(firstTree, watcher.getSnapshot().check)
    for (let tick = 0; tick < 6; tick += 1) {
      await Promise.resolve()
    }

    const afterFileCheck = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(afterFileCheck, watcher.getSnapshot().check)
    expect(collectLinkUrls(afterFileCheck)).toEqual([createNativeChatFileHref('src/app.ts')])
    const fileChecksBeforeRootUpdate = sendRequest.mock.calls.length

    const snapshotBefore = watcher.getSnapshot()
    const notificationsBefore = notifications
    existence.setKnownWorkspaceRoots(
      collectKnownWorkspaceRoots([{ path: '/Users/alice/repos/wt-new', hostId: 'local' }], 'local')
    )
    expect(notifications).toBe(notificationsBefore + 1)
    const snapshotAfter = watcher.getSnapshot()
    // Memoized markdown trees key on snapshot.check identity, so root updates must rotate it.
    expect(snapshotAfter.check).not.toBe(snapshotBefore.check)
    expect(snapshotAfter.peek).not.toBe(snapshotBefore.peek)

    const afterRootUpdate = parseMobileMarkdownTree(markdown, false, true)
    linkNativeChatFilePaths(afterRootUpdate, snapshotAfter.check)
    expect(collectLinkUrls(afterRootUpdate)).toEqual([
      createNativeChatFileHref('src/app.ts'),
      createNativeChatFileHref('/Users/alice/repos/wt-new')
    ])
    expect(sendRequest).toHaveBeenCalledTimes(fileChecksBeforeRootUpdate)
    unsubscribe()
  })
})
