// @vitest-environment happy-dom
import { Profiler, useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { botRefKey } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcFailure } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { BotItemPane } from './BotItemPane'
import {
  loadedBotItemWalkList,
  OPEN_BOT_ITEM_STORAGE_KEY,
  useBotItemWalk
} from './use-bot-item-walk'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }

const showBotItem = vi.hoisted(() => vi.fn<() => Promise<Page>>())
vi.mock('./use-bot-items', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showBotItem
}))
// Keep BotItemBody lightweight while preserving real BotItemPane + BotItemView focus & error lifecycle.
vi.mock('./BotItemHeader', () => ({
  BotItemHeader: ({ item }: { item: BotItem }) => <div data-testid="item-title">{item.title}</div>
}))
vi.mock('./BotItemCommentBox', () => ({
  BotItemCommentBox: () => <div data-testid="comment-box" />
}))
vi.mock('./BotItemActivityList', () => ({
  BotItemActivityList: () => <div data-testid="activity-list" />
}))

const emptyGroups: BotItemGroups = {
  needs_you: [],
  working: [],
  waiting: [],
  planned: [],
  snoozed: [],
  stale: [],
  closed: []
}

const telemetryTrack = vi.fn(async () => true)

function Panel({ botKey, openUid }: { botKey: string; openUid?: string }) {
  const walk = useBotItemWalk(loadedBotItemWalkList(emptyGroups), botKey)
  return (
    <>
      <button type="button" onClick={() => openUid && walk.open(openUid)}>
        Open
      </button>
      {walk.uid ? (
        <BotItemPane
          bot={fixtureCos}
          uid={walk.uid}
          walk={walk}
          offline={false}
          onBack={() => walk.close()}
          onColdRestoreOutcome={
            walk.coldPhase === 'cold_pending' ? walk.settleColdRestore : undefined
          }
        />
      ) : (
        <div data-testid="home-list">Home</div>
      )}
    </>
  )
}

function Host({
  botKey,
  openUid,
  initialMounted = true,
  onCommit
}: {
  botKey: string
  openUid?: string
  initialMounted?: boolean
  onCommit?: () => void
}) {
  const [mounted, setMounted] = useState(initialMounted)
  return (
    <TooltipProvider>
      <textarea data-testid="chat-composer" />
      <button type="button" onClick={() => setMounted((value) => !value)}>
        Toggle
      </button>
      <Profiler id="cold-restore" onRender={() => onCommit?.()}>
        {mounted ? <Panel botKey={botKey} openUid={openUid} /> : null}
      </Profiler>
    </TooltipProvider>
  )
}

function rpcError(code: RuntimeRpcFailure['error']['code']): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: 'rpc-1',
    ok: false,
    error: { code, message: code }
  })
}

let seq = 0

beforeEach(() => {
  showBotItem.mockReset()
  telemetryTrack.mockClear()
  vi.stubGlobal('api', { telemetryTrack })
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('BotItemPane cold restore', () => {
  it('does not steal focus from a pre-focused composer on cold mount, mid-load remount, or delayed load', async () => {
    const botKey = botRefKey({ ...fixtureCos, id: `focus-${++seq}` })
    const item = makeTestBotItem(2185, { uid: 'uid-2185', title: 'Track release' })
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify({ [botKey]: { uid: item.uid } }))

    const firstRead = Promise.withResolvers<Page>()
    const remountRead = Promise.withResolvers<Page>()
    showBotItem.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(remountRead.promise)

    // Focus the chat composer BEFORE mounting the cold-restored panel so a mount-time focus grab fails.
    render(<Host botKey={botKey} openUid={item.uid} initialMounted={false} />)
    const composer = screen.getByTestId('chat-composer')
    composer.focus()
    expect(document.activeElement).toBe(composer)

    act(() => screen.getByRole('button', { name: 'Toggle' }).click())
    expect(document.activeElement).toBe(composer)

    // Unmount and remount mid-load (tab switch): focus stays in the composer while still cold_pending.
    act(() => screen.getByRole('button', { name: 'Toggle' }).click())
    composer.focus()
    act(() => screen.getByRole('button', { name: 'Toggle' }).click())
    expect(document.activeElement).toBe(composer)

    // Delayed authoritative read settles as shown: focus still stays in the chat composer.
    await act(async () => remountRead.resolve({ item, events: [], earlierCursor: null }))
    await waitFor(() => expect(screen.getByTestId('item-title').textContent).toBe('Track release'))
    expect(document.activeElement).toBe(composer)
    expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
      panel: 'bot',
      result: 'shown'
    })

    // Deliberate open still focuses the item pane.
    cleanup()
    localStorage.clear()
    showBotItem.mockResolvedValueOnce({ item, events: [], earlierCursor: null })
    render(
      <Host botKey={botRefKey({ ...fixtureCos, id: `deliberate-${++seq}` })} openUid={item.uid} />
    )
    screen.getByTestId('chat-composer').focus()
    act(() => screen.getByRole('button', { name: 'Open' }).click())
    await waitFor(() => expect(screen.getByTestId('item-title')).toBeTruthy())
    expect(document.activeElement?.closest('[data-bot-item-pane]')).not.toBeNull()
  })

  it.each([
    ['not_found', 'missing'],
    ['forbidden', 'forbidden']
  ] as const)(
    'clears storage and returns to Home without tombstone flash on any commit for cold %s',
    async (code, expectedResult) => {
      const botKey = botRefKey({ ...fixtureCos, id: `gone-${code}-${++seq}` })
      localStorage.setItem(
        OPEN_BOT_ITEM_STORAGE_KEY,
        JSON.stringify({ [botKey]: { uid: `uid-${code}` } })
      )
      showBotItem.mockRejectedValueOnce(rpcError(code))

      const commitTexts: string[] = []
      render(
        <Host botKey={botKey} onCommit={() => commitTexts.push(document.body.textContent ?? '')} />
      )
      await waitFor(() => expect(screen.getByTestId('home-list')).toBeTruthy())
      expect(commitTexts.length).toBeGreaterThanOrEqual(2)
      for (const text of commitTexts) {
        expect(text).not.toMatch(/This item was deleted|Couldn.?t load/i)
      }
      expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()
      expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
        panel: 'bot',
        result: expectedResult
      })
    }
  )

  it('preserves storage hint on cold read_failed without error flash on any commit', async () => {
    const botKey = botRefKey({ ...fixtureCos, id: `read-failed-${++seq}` })
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [botKey]: { uid: 'uid-flaky' } })
    )
    showBotItem.mockRejectedValueOnce(new Error('network blip'))

    const commitTexts: string[] = []
    render(
      <Host botKey={botKey} onCommit={() => commitTexts.push(document.body.textContent ?? '')} />
    )
    await waitFor(() => expect(screen.getByTestId('home-list')).toBeTruthy())
    expect(commitTexts.length).toBeGreaterThanOrEqual(2)
    for (const text of commitTexts) {
      expect(text).not.toMatch(/This item was deleted|Couldn.?t load/i)
    }
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-flaky' }
    })
    expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
      panel: 'bot',
      result: 'read_failed'
    })
  })

  it('keeps the deleted notice on a deliberate (non-cold) open', async () => {
    const botKey = botRefKey({ ...fixtureCos, id: `deliberate-gone-${++seq}` })
    showBotItem.mockRejectedValueOnce(rpcError('not_found'))

    render(<Host botKey={botKey} openUid="uid-gone" />)
    act(() => screen.getByRole('button', { name: 'Open' }).click())
    expect(await screen.findByText('This item was deleted.')).toBeTruthy()
    expect(telemetryTrack).not.toHaveBeenCalled()
  })
})
