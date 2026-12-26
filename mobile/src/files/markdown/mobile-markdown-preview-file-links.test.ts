import { describe, expect, it, vi } from 'vitest'
import { linkNativeChatFilePaths } from '../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { routeMarkdownHref } from '../../components/markdown/links/markdown-href-routing'
import { parseMobileMarkdownTree } from '../../components/markdown/parsing/mobile-markdown-tree'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { mobileMarkdownFileLink } from './mobile-markdown-file-link'
import { createMobileMarkdownPreviewFileLinks } from './mobile-markdown-preview-file-links'

type SendRequest = UnvalidatedRpcRequestPort['sendRequest']

const params = {
  hostId: 'host-1',
  worktreeId: 'wt-1',
  source: 'worktree' as const,
  relativePath: 'docs/guide.md'
}

const DOCUMENT = [
  'Built with React/Next.js and Node/Express.js.',
  'Run `Node.js` 20; start from `App.tsx`, api/setup.md and ../README.md.'
].join('\n\n')

function askedPaths(request: unknown): string[] {
  if (
    !request ||
    typeof request !== 'object' ||
    !('relativePaths' in request) ||
    !Array.isArray(request.relativePaths)
  ) {
    throw new Error('expected a files.pathsExist request')
  }
  return request.relativePaths.map(String)
}

// The paths a tap would open, as the preview passes them to onOpenFile.
function linkedPaths(node: unknown): string[] {
  if (!node || typeof node !== 'object') {
    return []
  }
  const paths: string[] = []
  if ('type' in node && node.type === 'link' && 'url' in node && typeof node.url === 'string') {
    const route = routeMarkdownHref(node.url)
    if (route.kind === 'file') {
      paths.push(route.pathText)
    }
  }
  if ('children' in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      paths.push(...linkedPaths(child))
    }
  }
  return paths
}

describe('Markdown preview file links', () => {
  it('links only the files the host has, read from the document folder', async () => {
    const onHost = new Set(['docs/api/setup.md', 'README.md'])
    const sendRequest = vi.fn<SendRequest>(async (_method, request) => ({
      id: 'r1',
      ok: true,
      result: askedPaths(request).map((path) => ({ exists: onHost.has(path) }))
    }))
    const existence = createMobileMarkdownPreviewFileLinks({ sendRequest }, params)
    const watcher = existence?.watch()
    const refreshed = vi.fn()
    const unsubscribe = watcher?.subscribe(refreshed)
    const render = (): string[] => {
      const tree = parseMobileMarkdownTree(DOCUMENT, false, false)
      linkNativeChatFilePaths(tree, (link) => watcher?.getSnapshot().check(link) ?? false)
      return linkedPaths(tree)
    }

    render()
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalled())

    const linked = render()
    expect(linked).toEqual(['api/setup.md', '../README.md'])
    expect(linked.map((path) => mobileMarkdownFileLink(params, path)?.params.relativePath)).toEqual(
      ['docs/api/setup.md', 'README.md']
    )
    unsubscribe?.()
  })
})
