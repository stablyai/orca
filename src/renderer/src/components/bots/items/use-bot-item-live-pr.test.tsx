// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatLinkPeekContext } from '@/components/native-chat/links/previews/native-chat-link-peek-context'
import type * as Preview from '@/components/native-chat/links/previews/native-chat-github-link-preview'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AppState } from '@/store/types'
import {
  botItemLinkRows,
  type BotItemGitHubRow
} from '../../../../../shared/bots/bot-item-link-rows'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { BotItemRow } from './BotItemRow'
import { BotItemWorkLinks } from './BotItemWorkLinks'
import { useBotItemLivePr } from './use-bot-item-live-pr'

const host = vi.hoisted(() => {
  const fake: {
    asked: number[]
    answer: 'merged' | 'open' | 'fail'
    gate: Promise<void> | null
  } = { asked: [], answer: 'merged', gate: null }
  return fake
})

// Only the host round trip is faked: lookup routing, the shared cache and both hooks are the app's.
vi.mock(
  '@/components/native-chat/links/previews/native-chat-github-link-preview',
  async (importOriginal) => {
    const actual: typeof Preview = await importOriginal()
    const { createHoverPreviewCache } =
      await import('@/components/native-chat/links/previews/native-chat-hover-preview-cache')
    const cache = createHoverPreviewCache<GitHubWorkItem>({
      freshMs: 60_000,
      maxEntries: 32
    })
    const load: typeof actual.loadRoutedGitHubLinkPreview = (authority, link, route) =>
      cache.load(
        actual.routedGitHubLinkPreviewKey(authority, link, route?.read() ?? null),
        async () => {
          host.asked.push(link.number)
          await host.gate
          if (host.answer === 'fail') {
            throw new Error('offline')
          }
          return {
            id: String(link.number),
            type: 'pr',
            number: link.number,
            title: 'Fix',
            state: host.answer,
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

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  host.answer = 'merged'
  host.gate = null
  useAppStore.setState({ prCache: {} })
})

const routed = ({ children }: { children: ReactNode }) =>
  createElement(
    NativeChatLinkPeekContext.Provider,
    {
      value: {
        githubRepo: null,
        githubRoutingAuthorityKey: 'local',
        webPreviews: null
      }
    },
    children
  )

const url = (number: number) => `https://github.com/acme/app/pull/${number}`
const asked = (number: number) => host.asked.filter((n) => n === number).length

/** The host's read: by default open with green checks, before the merge. */
function hostRow(number: number, state: 'open' | 'merged' = 'open', checkedAt = 100) {
  const [row] = botItemLinkRows([{ kind: 'url', ref: url(number) }])
  if (row?.kind !== 'github') {
    throw new Error('Expected a GitHub row')
  }
  return { ...row, state, checks: 'success', checkedAt }
}

/** This window's PR cache read the same PR in `state` at `fetchedAt`, under key `k<number><key>`. */
function cacheRead(
  number: number,
  state: 'open' | 'draft' | 'merged',
  fetchedAt: number,
  key = ''
) {
  const entry: AppState['prCache'][string] = {
    data: {
      number,
      title: 'Fix',
      state,
      url: url(number),
      checksStatus: 'success',
      updatedAt: '2026-11-30T00:00:00Z',
      mergeable: 'UNKNOWN'
    },
    fetchedAt
  }
  useAppStore.setState((current) => ({
    prCache: { ...current.prCache, [`k${number}${key}`]: entry }
  }))
}

it('lets a merged read beat a known open host state, on the chip and after a remount', async () => {
  const row = hostRow(42)
  const chip = renderHook(() => useBotItemLivePr(row, true), {
    wrapper: routed
  })
  await act(async () => {})
  expect(chip.result.current).toMatchObject({ state: 'merged', checks: null })
  chip.unmount()

  // A remounted chip, or a "+N" row not yet on screen, paints merged from the cache without asking.
  const overflowRow = renderHook(() => useBotItemLivePr(row, false), {
    wrapper: routed
  })
  expect(overflowRow.result.current).toMatchObject({
    state: 'merged',
    checks: null
  })
  expect(asked(42)).toBe(1)

  // A state that can't become merged is never asked about.
  const closed: BotItemGitHubRow = { ...hostRow(43), state: 'closed' }
  expect(renderHook(() => useBotItemLivePr(closed, true), { wrapper: routed }).result.current).toBe(
    closed
  )
  await act(async () => {})
  expect(asked(43)).toBe(0)
})

it('shows a merge the link preview knows over an older closed host read, without asking', async () => {
  renderHook(() => useBotItemLivePr(hostRow(44), true), { wrapper: routed })
  await act(async () => {})
  // The Activity glyph reads this way: never on screen as far as the lookup knows.
  const closed: BotItemGitHubRow = { ...hostRow(44), state: 'closed' }
  const glyph = renderHook(() => useBotItemLivePr(closed, false), { wrapper: routed })
  expect(glyph.result.current).toMatchObject({ state: 'merged', checks: null })
  expect(asked(44)).toBe(1)
})

// A row's card sits outside the item page's preview context: it brings the bot's, and only when shown.
it.each([
  ['needs_you', 101],
  ['waiting', 102]
] as const)('looks up a %s row’s PR when its card shows, not with the row', async (status, n) => {
  // Without an observer a mounted chip counts as on screen.
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.useFakeTimers()
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: fixtureCos.folderWorkspaceId, folderPath: '/bots/cos' })
    ]
  })
  const item = makeTestBotItem(n, {
    title: 'Ship it',
    status,
    question: status === 'needs_you' ? { eventId: 'e1', text: 'Merge?' } : null,
    wait: status === 'waiting' ? { text: 'Review', at: 100 } : null,
    links: [
      {
        kind: 'pr',
        ref: `acme/app#${n}`,
        pr: {
          shown: true,
          ref: `acme/app#${n}`,
          number: n,
          url: url(n),
          state: 'open',
          checks: null,
          review: null,
          checkedAt: 100
        }
      }
    ]
  })
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(BotItemRow, {
        item,
        bot: fixtureCos,
        stale: false,
        snoozing: { snooze: () => {}, pick: () => {}, dialog: null },
        unseen: false,
        selected: false,
        selecting: false,
        now: 200,
        onSelect: () => {},
        onAction: () => {}
      })
    )
  )
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(asked(n)).toBe(0)

  fireEvent.pointerEnter(screen.getByRole('button', { name: /Ship it/, description: /./ }), {
    pointerType: 'mouse'
  })
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(asked(n)).toBe(1)
  expect(screen.getByRole('button', { name: new RegExp(`acme/app.*#${n}`) }).textContent).toContain(
    'Merged'
  )
})

it.each([
  ['host merged, newer cache open', 'merged', 'open', 200],
  ['host merged, cache open at the same time', 'merged', 'open', 100],
  ['host open, older cache merged', 'open', 'merged', 50],
  ['host open, cache merged at the same time', 'open', 'merged', 100]
] as const)(
  'shows merged for %s, whatever the preview cache holds',
  async (_, at, cached, time) => {
    // Unrouted, failed and open preview answers each leave the known merged state alone.
    for (const [number, preview] of [
      [61, null],
      [62, 'fail'],
      [63, 'open']
    ] as const) {
      if (preview) {
        host.answer = preview
      }
      cacheRead(number, cached, time)
      const chip = renderHook(() => useBotItemLivePr(hostRow(number, at), true), {
        wrapper: preview ? routed : undefined
      })
      await act(async () => {})
      expect(chip.result.current.state).toBe('merged')
      // Merged is never asked about again.
      expect(asked(number)).toBe(0)
      chip.unmount()
    }
  }
)

it('keeps a merged PR cache read over a newer open read of the same PR under another key', async () => {
  cacheRead(91, 'merged', 150, 'a')
  cacheRead(91, 'open', 300, 'b')
  const chip = renderHook(() => useBotItemLivePr(hostRow(91), true))
  await act(async () => {})
  expect(chip.result.current).toMatchObject({
    state: 'merged',
    checkedAt: 150
  })
})

it('asks about a cold PR only once it shows', async () => {
  const row = hostRow(71)
  const chip = renderHook(({ visible }) => useBotItemLivePr(row, visible), {
    wrapper: routed,
    initialProps: { visible: false }
  })
  await act(async () => {})
  expect(asked(71)).toBe(0)
  expect(chip.result.current).toBe(row)

  chip.rerender({ visible: true })
  await act(async () => {})
  expect(asked(71)).toBe(1)
  expect(chip.result.current).toMatchObject({ state: 'merged', checks: null })
})

it('drops a queued lookup when its chip unmounts before a slot frees', async () => {
  let open = (): void => {}
  host.gate = new Promise((resolve) => (open = resolve))
  // Two lookups hold both slots; the third waits in line.
  const held = [81, 82].map((number) =>
    renderHook(() => useBotItemLivePr(hostRow(number), true), {
      wrapper: routed
    })
  )
  const queued = renderHook(() => useBotItemLivePr(hostRow(83), true), {
    wrapper: routed
  })
  await act(async () => {})
  expect([asked(81), asked(82), asked(83)]).toEqual([1, 1, 0])

  queued.unmount()
  open()
  await act(async () => {})
  expect(asked(83)).toBe(0)
  held.forEach((chip) => expect(chip.result.current.state).toBe('merged'))
})

// A card shows only some PRs, so one its chip shows merged must not keep an open one out.
it('ranks a PR merged by its link preview behind the open ones, though the host says open', async () => {
  // Only the preview cache learns #4 merged: no host read or PR cache says so.
  renderHook(() => useBotItemLivePr(hostRow(4), true), { wrapper: routed })
  await act(async () => {})
  host.answer = 'open'
  const links = [1, 2, 3, 4].map((number) => ({
    kind: 'pr' as const,
    ref: `acme/app#${number}`,
    pr: {
      shown: true as const,
      ref: `acme/app#${number}`,
      number,
      url: url(number),
      state: 'open' as const,
      checks: null,
      review: null,
      checkedAt: 100
    }
  }))
  render(createElement(BotItemWorkLinks, { links }), { wrapper: routed })
  await act(async () => {})

  const shown = screen.getAllByRole('button').map((chip) => /#\d+/.exec(chip.textContent)?.[0])
  expect(shown).toEqual(['#3', '#2', '#1'])
})
