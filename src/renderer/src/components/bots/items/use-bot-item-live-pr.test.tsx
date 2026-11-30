// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatLinkPeekContext } from '@/components/native-chat/links/previews/native-chat-link-peek-context'
import type * as Preview from '@/components/native-chat/links/previews/native-chat-github-link-preview'
import { botItemLinkRows } from '../../../../../shared/bots/bot-item-link-rows'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { useBotItemLivePr } from './use-bot-item-live-pr'

const lookups = vi.hoisted(() => ({ count: 0 }))

// Only the host round trip is faked: lookup routing, the shared cache and both hooks are the app's.
vi.mock(
  '@/components/native-chat/links/previews/native-chat-github-link-preview',
  async (importOriginal) => {
    const actual: typeof Preview = await importOriginal()
    const { createHoverPreviewCache } =
      await import('@/components/native-chat/links/previews/native-chat-hover-preview-cache')
    const cache = createHoverPreviewCache<GitHubWorkItem>({ freshMs: 60_000, maxEntries: 8 })
    const load: typeof actual.loadRoutedGitHubLinkPreview = (authority, link, route) =>
      cache.load(
        actual.routedGitHubLinkPreviewKey(authority, link, route?.read() ?? null),
        async () => {
          lookups.count++
          return {
            id: String(link.number),
            type: 'pr',
            number: link.number,
            title: 'Fix',
            state: 'merged',
            url: `https://github.com/${link.slug.owner}/${link.slug.repo}/pull/${link.number}`,
            labels: [],
            updatedAt: '2026-11-30T00:00:00Z',
            author: null,
            repoId: 'repo'
          }
        }
      )
    return {
      ...actual,
      subscribeGitHubLinkPreview: cache.subscribe,
      readGitHubLinkPreviewByKey: cache.read,
      loadRoutedGitHubLinkPreview: load
    }
  }
)

afterEach(cleanup)

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    NativeChatLinkPeekContext.Provider,
    { value: { githubRepo: null, githubRoutingAuthorityKey: 'local', webPreviews: null } },
    children
  )

function hostRow() {
  const [row] = botItemLinkRows([{ kind: 'url', ref: 'https://github.com/acme/app/pull/42' }])
  if (row?.kind !== 'github') {
    throw new Error('Expected a GitHub row')
  }
  // The host read it open with green checks, before the merge.
  return { ...row, state: 'open' as const, checks: 'success', checkedAt: 100 }
}

it('lets a merged read beat a known open host state, on the chip and after a remount', async () => {
  const row = hostRow()
  const chip = renderHook(() => useBotItemLivePr(row, true), { wrapper })
  await act(async () => {})
  expect(chip.result.current).toMatchObject({ state: 'merged', checks: null })
  chip.unmount()

  // A remounted chip, or a "+N" row not yet on screen, paints merged from the cache without asking.
  const overflowRow = renderHook(() => useBotItemLivePr(row, false), { wrapper })
  expect(overflowRow.result.current).toMatchObject({ state: 'merged', checks: null })
  expect(lookups.count).toBe(1)

  // A state that can't become merged is never asked about.
  const closed = { ...row, state: 'closed' as const }
  expect(renderHook(() => useBotItemLivePr(closed, true), { wrapper }).result.current).toBe(closed)
})
