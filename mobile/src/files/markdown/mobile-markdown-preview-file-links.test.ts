import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileLinkExists } from '../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import {
  detectedFilePathLinks,
  detectFilePathSegments,
  resolveFilePathCodeSpan
} from '../../components/markdown/links/markdown-file-path-detection'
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

// The paths a tap would open, as the preview draws and passes them to onOpenFile.
function linkedPaths(node: unknown, exists: FileLinkExists): string[] {
  if (!node || typeof node !== 'object') {
    return []
  }
  if ('type' in node && 'value' in node && typeof node.value === 'string') {
    if (node.type === 'inlineCode') {
      const path = resolveFilePathCodeSpan(node.value)
      return path && detectedFilePathLinks(node.value, path, exists) ? [path] : []
    }
    return detectFilePathSegments(node.value).flatMap((segment) =>
      segment.type === 'file' && detectedFilePathLinks(segment.value, segment.path, exists)
        ? [segment.path]
        : []
    )
  }
  return 'children' in node && Array.isArray(node.children)
    ? node.children.flatMap((child) => linkedPaths(child, exists))
    : []
}

// The paths linked once the host's answer refreshes the preview.
async function linkedPathsAfterAnswer(
  sendRequest: SendRequest,
  relativePath: string,
  content: string
): Promise<string[]> {
  const existence = createMobileMarkdownPreviewFileLinks(
    { sendRequest },
    { ...params, relativePath }
  )
  const watcher = existence?.watch()
  const refreshed = vi.fn()
  const unsubscribe = watcher?.subscribe(refreshed)
  const tree = parseMobileMarkdownTree(content, false, false)
  const render = (): string[] =>
    linkedPaths(tree, (link) => watcher?.getSnapshot().check(link) ?? false)

  render()
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalled())
  const linked = render()
  unsubscribe?.()
  return linked
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Markdown preview file links', () => {
  it('links only the files the host has, read from the document folder', async () => {
    const onHost = new Set(['docs/api/setup.md', 'README.md'])
    const linked = await linkedPathsAfterAnswer(
      async (_method, request) => ({
        id: 'r1',
        ok: true,
        result: askedPaths(request).map((path) => ({ exists: onHost.has(path) }))
      }),
      params.relativePath,
      DOCUMENT
    )

    expect(linked).toEqual(['api/setup.md', '../README.md'])
    expect(linked.map((path) => mobileMarkdownFileLink(params, path)?.params.relativePath)).toEqual(
      ['docs/api/setup.md', 'README.md']
    )
  })

  it('links the paths of a document in a folder with a space on a host without the check', async () => {
    const linked = await linkedPathsAfterAnswer(
      async () => ({
        id: 'r1',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method: files.pathsExist' }
      }),
      'My Docs/guide.md',
      'See api/setup.md.'
    )

    expect(linked).toEqual(['api/setup.md'])
  })

  it('retries paths that failed together in as few requests as it first asked', async () => {
    vi.useFakeTimers()
    const sendRequest = vi.fn<SendRequest>().mockRejectedValue(new Error('offline'))
    const watcher = createMobileMarkdownPreviewFileLinks({ sendRequest }, params)?.watch()
    const unsubscribe = watcher?.subscribe(() => {})
    for (let index = 0; index < 1_000; index += 1) {
      const path = `src/file-${index}.ts`
      detectedFilePathLinks(path, path, watcher?.getSnapshot().check)
    }

    await vi.advanceTimersByTimeAsync(0)
    expect(sendRequest).toHaveBeenCalledTimes(8)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sendRequest).toHaveBeenCalledTimes(16)
    unsubscribe?.()
  })
})
