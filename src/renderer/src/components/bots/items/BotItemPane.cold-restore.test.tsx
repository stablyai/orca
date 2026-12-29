// @vitest-environment happy-dom
import { Profiler } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { botRefKey } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcFailure } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { groupBotsItems } from '../../../../../shared/bots/bot-item-groups'
import { BotItemPane } from './BotItemPane'
import {
  loadedBotItemWalkList,
  OPEN_BOT_ITEM_STORAGE_KEY,
  useBotItemWalk
} from './use-bot-item-walk'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }

const showBotItem = vi.hoisted(() => vi.fn<() => Promise<Page>>())
vi.mock('./list/use-bot-items', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showBotItem
}))
// Keep BotItemBody lightweight while preserving real BotItemPane + BotItemView focus & error lifecycle.
vi.mock('./BotItemHeader', () => ({
  BotItemHeader: ({ item }: { item: BotItem }) => <div data-testid="item-title">{item.title}</div>
}))
vi.mock('./comments/BotItemCommentBox', () => ({
  BotItemCommentBox: () => <div data-testid="comment-box" />
}))
vi.mock('./activity/BotItemActivityList', () => ({
  BotItemActivityList: () => <div data-testid="activity-list" />
}))

const list = loadedBotItemWalkList(groupBotsItems([], 0))
const telemetryTrack = vi.fn(async () => true)

function Panel({ botKey, openUid }: { botKey: string; openUid?: string }) {
  const walk = useBotItemWalk(list, botKey)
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

function host(botKey?: string, openUid?: string, onCommit?: () => void) {
  return (
    <TooltipProvider>
      <textarea data-testid="chat-composer" />
      <Profiler id="cold-restore" onRender={() => onCommit?.()}>
        {botKey && <Panel botKey={botKey} openUid={openUid} />}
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
    const botKey = botRefKey(fixtureCos)
    const item = makeTestBotItem(2185, { uid: 'uid-2185', title: 'Track release' })
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify({ [botKey]: { uid: item.uid } }))

    const firstRead = Promise.withResolvers<Page>()
    const remountRead = Promise.withResolvers<Page>()
    showBotItem.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(remountRead.promise)

    // Focus the chat composer BEFORE mounting the cold-restored panel so a mount-time focus grab fails.
    const { rerender } = render(host())
    const composer = screen.getByTestId('chat-composer')
    composer.focus()
    expect(document.activeElement).toBe(composer)

    rerender(host(botKey))
    expect(document.activeElement).toBe(composer)

    // Unmount and remount mid-load (tab switch): focus stays in the composer while still cold_pending.
    rerender(host())
    composer.focus()
    rerender(host(botKey, item.uid))
    expect(document.activeElement).toBe(composer)

    // Delayed authoritative read settles as shown: focus still stays in the chat composer.
    await act(async () => remountRead.resolve({ item, events: [], earlierCursor: null }))
    await waitFor(() => expect(screen.getByTestId('item-title').textContent).toBe('Track release'))
    expect(document.activeElement).toBe(composer)
    expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
      panel: 'bot',
      result: 'shown'
    })

    act(() => screen.getByRole('button', { name: 'Open' }).click())
    expect(document.activeElement?.closest('[data-bot-item-pane]')).not.toBeNull()

    // Deliberate open still focuses the item pane.
    cleanup()
    localStorage.clear()
    showBotItem.mockResolvedValueOnce({ item, events: [], earlierCursor: null })
    render(host('deliberate', item.uid))
    screen.getByTestId('chat-composer').focus()
    act(() => screen.getByRole('button', { name: 'Open' }).click())
    await waitFor(() => expect(screen.getByTestId('item-title')).toBeTruthy())
    expect(document.activeElement?.closest('[data-bot-item-pane]')).not.toBeNull()
  })

  it.each([
    ['not_found', 'missing'],
    ['forbidden', 'forbidden'],
    ['network', 'read_failed']
  ] as const)(
    'returns Home without a deleted notice or alert on any commit for %s',
    async (code, result) => {
      const botKey = botRefKey({ ...fixtureCos, id: code })
      const saved = JSON.stringify({ [botKey]: { uid: `uid-${code}` } })
      localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, saved)
      showBotItem.mockRejectedValueOnce(code === 'network' ? new Error('offline') : rpcError(code))
      let commits = 0
      const checkCommit = (): void => {
        commits++
        expect(document.querySelector('[role="alert"]')).toBeNull()
        expect(document.body.textContent).not.toMatch(/This item was deleted|Couldn't read/)
      }
      render(host(botKey, undefined, checkCommit))
      expect(await screen.findByTestId('home-list')).toBeTruthy()
      expect(commits).toBeGreaterThanOrEqual(2)
      expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBe(
        result === 'read_failed' ? saved : null
      )
      expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
        panel: 'bot',
        result
      })
    }
  )

  it('keeps the deleted notice on a deliberate (non-cold) open', async () => {
    const botKey = 'deliberate-gone'
    showBotItem.mockRejectedValueOnce(rpcError('not_found'))

    render(host(botKey, 'uid-gone'))
    act(() => screen.getByRole('button', { name: 'Open' }).click())
    expect(await screen.findByText('This item was deleted.')).toBeTruthy()
    expect(telemetryTrack).not.toHaveBeenCalled()
  })
})
