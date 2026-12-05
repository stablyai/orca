// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { patchLookAround, type BotLookAround } from '../../../../../shared/bots/bot-look-around'
import { lookAroundEditorBot as base } from './look-around-editor.test-fixture'

const probe = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/components/bots/use-look-around-status', () => ({
  lookAroundHostTakesCustom: probe,
  refreshLookAroundStatus: vi.fn()
}))
vi.mock('@/components/bots/bot-look-around-copy', () => ({
  viewerTimeZone: () => 'America/Los_Angeles'
}))
import { useLookAroundEdit } from './use-look-around-edit'

function deferred() {
  let resolve!: (ok: boolean) => void
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function editor() {
  let saved: BotLookAround = { ...base.lookAround!, every: 'every-4h' }
  const bot = { ...base, lookAround: saved }
  const update = vi.fn(async ({ lookAround }: BotUpdateParams['updates']) => {
    saved = patchLookAround(saved, lookAround ?? {}, 0, 'UTC')
    return { ...bot, lookAround: saved }
  })
  const view = renderHook(() =>
    useLookAroundEdit(
      bot,
      update,
      {
        setting: bot.lookAround,
        upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' }
      },
      null
    )
  )
  return { view, saved: () => saved }
}

beforeEach(() => probe.mockReset().mockResolvedValue(true))
afterEach(cleanup)

it.each<[string, boolean, boolean]>([
  ['zone then preset', false, false],
  ['zone then preset', true, false],
  ['zone then preset', false, true],
  ['zone then preset', true, true],
  ['Custom then zone', false, false],
  ['Custom then zone', true, false],
  ['Custom then zone', false, true],
  ['Custom then zone', true, true]
])(
  'preserves independent %s edits (reverse completion=%s, close first=%s)',
  async (order, reverse, close) => {
    const first = deferred()
    const second = deferred()
    probe.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const e = editor()
    act(() => {
      if (order === 'zone then preset') {
        e.view.result.current.change({ timezone: 'America/Los_Angeles' })
        e.view.result.current.change({ every: 'mornings' })
      } else {
        e.view.result.current.change({ every: 'custom' })
        e.view.result.current.change({ timezone: 'America/Los_Angeles' })
      }
    })
    if (close) {
      e.view.unmount()
    }
    await act(async () => (reverse ? second : first).resolve(true))
    await act(async () => (reverse ? first : second).resolve(true))
    if (order === 'zone then preset') {
      expect(e.saved()).toMatchObject({ every: 'mornings', timezone: 'America/Los_Angeles' })
    } else {
      expect(e.saved()).toMatchObject({ every: 'custom', timezone: 'America/Los_Angeles' })
    }
  }
)

it.each<[string | null, string | null, string]>([
  ['America/Los_Angeles', 'Asia/Tokyo', 'Asia/Tokyo'],
  ['America/Los_Angeles', null, 'host'],
  [null, 'America/Los_Angeles', 'America/Los_Angeles']
])('keeps the newer zone choice from %s to %s', async (firstZone, secondZone, expected) => {
  const first = deferred()
  const second = deferred()
  probe.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const e = editor()
  act(() => e.view.result.current.change({ timezone: firstZone }))
  act(() => e.view.result.current.change({ timezone: secondZone }))
  await act(async () => second.resolve(true))
  await act(async () => first.resolve(true))
  expect(e.saved().timezone).toBe(expected)
})

it('preserves newer on, weekday and focus choices from a pending multi-field Custom edit', async () => {
  const first = deferred()
  probe.mockReturnValueOnce(first.promise)
  const e = editor()
  act(() =>
    e.view.result.current.change({
      times: ['07:30', '14:00'],
      on: true,
      weekdaysOnly: true,
      focus: 'old focus'
    })
  )
  act(() => e.view.result.current.change({ on: false }))
  act(() => e.view.result.current.change({ weekdaysOnly: false }))
  act(() => e.view.result.current.change({ focus: 'new focus' }))
  await act(async () => first.resolve(true))
  expect(e.saved()).toMatchObject({
    every: 'custom',
    times: ['07:30', '14:00'],
    timezone: 'UTC',
    on: false,
    weekdaysOnly: false,
    focus: 'new focus'
  })
})

it('does not revive an older zone when the newer zone preflight fails', async () => {
  const first = deferred()
  const second = deferred()
  probe.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const e = editor()
  act(() => e.view.result.current.change({ timezone: 'America/Los_Angeles' }))
  act(() => e.view.result.current.change({ timezone: 'Asia/Tokyo' }))
  await act(async () => second.resolve(false))
  await act(async () => first.resolve(true))
  expect(e.saved().timezone).toBe('UTC')
})

it('releases a newer unzoned preset after the independent pending zone commits', async () => {
  const first = deferred()
  probe.mockReturnValueOnce(first.promise)
  let saved: BotLookAround = { ...base.lookAround!, every: 'every-4h', timezone: undefined }
  const view = renderHook(() => {
    const [bot, setBot] = useState({ ...base, lookAround: saved })
    const update = async ({ lookAround }: BotUpdateParams['updates']) => {
      saved = patchLookAround(saved, lookAround ?? {}, 0, 'UTC')
      const updated = { ...bot, lookAround: saved }
      setBot(updated)
      return updated
    }
    return useLookAroundEdit(
      bot,
      update,
      {
        setting: bot.lookAround,
        upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' }
      },
      null
    )
  })
  act(() => view.result.current.change({ every: 'custom' }))
  act(() => view.result.current.answerZone('UTC'))
  act(() => view.result.current.change({ every: 'mornings' }))
  await act(async () => first.resolve(true))
  expect(saved).toMatchObject({ every: 'mornings', timezone: 'UTC' })
})

/** An unzoned bot on a host whose clock differs from the viewer's, so a schedule edit asks for a zone;
 *  `saveElsewhere` lands a save from another device, as reopening Settings re-reads it. */
function askingEditor(refuse: (call: number) => Promise<boolean> = async () => false) {
  let saved: BotLookAround = { ...base.lookAround!, every: 'every-4h', timezone: undefined }
  let calls = 0
  // Resolves the saved bot, or null when the host refuses (as updateBotReporting does).
  const update = vi.fn(async ({ lookAround }: BotUpdateParams['updates']) => {
    if (await refuse(++calls)) {
      return null
    }
    saved = patchLookAround(saved, lookAround ?? {}, 0, 'UTC')
    return { ...base, lookAround: saved }
  })
  const view = renderHook(
    ({ lookAround }) =>
      useLookAroundEdit(
        { ...base, lookAround },
        update,
        { setting: lookAround, upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' } },
        null
      ),
    { initialProps: { lookAround: saved } }
  )
  return {
    view,
    update,
    saved: () => saved,
    saveElsewhere: (next: Partial<BotLookAround>) => {
      saved = { ...saved, ...next }
      view.rerender({ lookAround: saved })
    }
  }
}

it('never saves a schedule edit dismissed with Not now when a zone is saved elsewhere', async () => {
  const e = askingEditor()
  act(() => e.view.result.current.change({ every: 'mornings' }))
  expect(e.view.result.current.asking).toBe(true)
  act(() => e.view.result.current.dismissZone())

  act(() => e.saveElsewhere({ timezone: 'Asia/Tokyo' }))
  await act(async () => {})

  expect(e.update).not.toHaveBeenCalled()
  expect(e.saved()).toMatchObject({ every: 'every-4h', timezone: 'Asia/Tokyo' })
})

it('saves only the zone chosen after Not now, not the dismissed schedule edit', async () => {
  const e = askingEditor()
  act(() => e.view.result.current.change({ every: 'mornings' }))
  act(() => e.view.result.current.dismissZone())

  await act(async () => e.view.result.current.answerZone('Asia/Tokyo'))

  expect(e.saved()).toMatchObject({ every: 'every-4h', timezone: 'Asia/Tokyo' })
})

it('never carries a refused zone choice into a later schedule edit', async () => {
  const e = askingEditor(async (call) => call === 1)
  await act(async () => e.view.result.current.change({ timezone: 'Asia/Tokyo' }))
  expect(e.update).toHaveBeenCalledTimes(1)

  await act(async () => e.view.result.current.change({ every: 'mornings' }))

  // Not saved with the refused zone: the edit asks for one again.
  expect(e.update).toHaveBeenCalledTimes(1)
  expect(e.view.result.current.asking).toBe(true)
})

it('keeps a newer zone choice when an older one is refused', async () => {
  const first = deferred()
  const e = askingEditor((call) => (call === 1 ? first.promise : Promise.resolve(false)))
  await act(async () => e.view.result.current.change({ timezone: 'Asia/Tokyo' }))
  await act(async () => e.view.result.current.change({ timezone: 'Europe/Paris' }))
  await act(async () => first.resolve(true))

  await act(async () => e.view.result.current.change({ every: 'mornings' }))

  expect(e.update).toHaveBeenLastCalledWith({
    lookAround: {
      every: 'mornings',
      timezone: 'Europe/Paris',
      editorTimeZone: 'America/Los_Angeles'
    }
  })
})

it('never carries a zone choice the host could not take into a later schedule edit', async () => {
  probe.mockResolvedValueOnce(false)
  const e = askingEditor()
  await act(async () => e.view.result.current.change({ timezone: 'Asia/Tokyo' }))

  await act(async () => e.view.result.current.change({ every: 'mornings' }))

  expect(e.update).not.toHaveBeenCalled()
  expect(e.view.result.current.asking).toBe(true)
})
