import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  linkGitHubReferences,
  type GitHubRepoReference
} from '#shared/github/markdown/github-reference-links'
import { createNativeChatFileLinkChecker } from '#shared/native-chat/file-access/native-chat-file-link-existence'
import {
  linkNativeChatFilePaths,
  type FileLinkExists
} from '#shared/native-chat/file-access/native-chat-file-link-tree'
import { createNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import {
  createMobileMarkdownSettledCache,
  mobileMarkdownSettledVariantKey
} from './mobile-markdown-settled-cache'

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

function resolveChatTree(
  cache: ReturnType<typeof createMobileMarkdownSettledCache>,
  source: string,
  fileLinkExists: FileLinkExists | undefined,
  githubRepo: GitHubRepoReference | null = null
) {
  const variant = mobileMarkdownSettledVariantKey({
    chatMath: true,
    documentImages: false,
    slackMentions: false,
    slackPeople: null,
    hasFileLinkExists: fileLinkExists !== undefined,
    fileLinkRootName: undefined,
    githubRepo,
    emojiShortcodes: false
  })
  return cache.resolve({
    source,
    chatMath: true,
    documentImages: false,
    variant,
    fileLinkExists,
    parse: () => parseMobileMarkdownTree(source, false, true),
    link: (tree, exists) => {
      if (exists) {
        linkNativeChatFilePaths(tree, exists, false)
      }
      if (githubRepo) {
        linkGitHubReferences(tree, githubRepo)
      }
    }
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createMobileMarkdownSettledCache', () => {
  it('re-registers watchers on hit, updates on recheck, and handles peek to check', async () => {
    vi.useFakeTimers()
    const cache = createMobileMarkdownSettledCache()
    const existing = new Set(['src/a.ts'])
    const checker = createNativeChatFileLinkChecker<string>({
      lookup: (link) => ({ kind: 'ask', key: link.pathText, target: link.pathText }),
      ask: (path) => Promise.resolve(existing.has(path))
    })

    const watcher1 = checker.watch()
    const unsub1 = watcher1.subscribe(() => {})
    resolveChatTree(cache, 'See src/a.ts', watcher1.getSnapshot().check)
    await vi.advanceTimersByTimeAsync(50)
    const linked = resolveChatTree(cache, 'See src/a.ts', watcher1.getSnapshot().check)
    expect(collectLinkUrls(linked)).toEqual([createNativeChatFileHref('src/a.ts')])
    unsub1()

    let watcher2Refreshed = false
    const watcher2 = checker.watch()
    expect(resolveChatTree(cache, 'See src/a.ts', watcher2.getSnapshot().check)).toBe(linked)
    const unsub2 = watcher2.subscribe(() => {
      watcher2Refreshed = true
    })

    existing.delete('src/a.ts')
    checker.recheck()
    await vi.advanceTimersByTimeAsync(50)
    expect(watcher2Refreshed).toBe(true)
    const afterDelete = resolveChatTree(cache, 'See src/a.ts', watcher2.getSnapshot().check)
    expect(collectLinkUrls(afterDelete)).toEqual([])
    expect(collectLinkUrls(linked)).toEqual([createNativeChatFileHref('src/a.ts')])
    unsub2()

    existing.add('src/b.ts')
    const watcher3 = checker.watch()
    const unsub3 = watcher3.subscribe(() => {})
    const peeked = resolveChatTree(cache, 'See src/b.ts', watcher3.getSnapshot().peek)
    expect(collectLinkUrls(peeked)).toEqual([])
    resolveChatTree(cache, 'See src/b.ts', watcher3.getSnapshot().check)
    await vi.advanceTimersByTimeAsync(50)
    const checked = resolveChatTree(cache, 'See src/b.ts', watcher3.getSnapshot().check)
    expect(collectLinkUrls(checked)).toEqual([createNativeChatFileHref('src/b.ts')])
    unsub3()
  })

  it('reuses >64 KB settled trees and evicts oldest entries under the byte budget', () => {
    const defaultCache = createMobileMarkdownSettledCache()
    const large = `\`\`\`txt\n${'a'.repeat(72_000)}\n\`\`\``
    const firstLarge = resolveChatTree(defaultCache, large, undefined)
    expect(resolveChatTree(defaultCache, large, undefined)).toBe(firstLarge)

    const smallCache = createMobileMarkdownSettledCache({
      maxEntryBytes: 1_500,
      maxLinkedBytes: 1_500,
      maxBaseBytes: 1_500
    })
    const rootA = resolveChatTree(smallCache, 'alpha 1', undefined)
    const rootB = resolveChatTree(smallCache, 'alpha 2', undefined)
    const rootC = resolveChatTree(smallCache, 'alpha 3', undefined)
    const oversized = 'x'.repeat(400)
    const overFirst = resolveChatTree(smallCache, oversized, undefined)

    expect(resolveChatTree(smallCache, 'alpha 2', undefined)).toBe(rootB)
    expect(resolveChatTree(smallCache, 'alpha 3', undefined)).toBe(rootC)
    expect(resolveChatTree(smallCache, oversized, undefined)).not.toBe(overFirst)
    expect(resolveChatTree(smallCache, 'alpha 1', undefined)).not.toBe(rootA)
  })

  it('re-links on async githubRepo and fileLinkExists updates without mutating trees', () => {
    const cache = createMobileMarkdownSettledCache()
    const source = 'Check src/a.ts and #123'
    const initial = resolveChatTree(cache, source, () => false, null)
    expect(collectLinkUrls(initial)).toEqual([])

    const repo: GitHubRepoReference = { owner: 'stablyai', repo: 'orca' }
    const updated = resolveChatTree(cache, source, (link) => link.pathText === 'src/a.ts', repo)
    expect(collectLinkUrls(updated)).toEqual([
      createNativeChatFileHref('src/a.ts'),
      'https://github.com/stablyai/orca/issues/123'
    ])
    expect(collectLinkUrls(initial)).toEqual([])
  })
})
