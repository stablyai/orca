// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BotItemGroupId } from '#shared/bots/bot-item-groups'
import { pruneBotItemGroupRows } from './bot-item-group-paging-memory'
import { useBotItemGroupPaging } from './BotItemGroupPaging'

afterEach(() => {
  cleanup()
  pruneBotItemGroupRows(new Set())
})

type Paging = Parameters<typeof useBotItemGroupPaging>[0]

function open(over: Partial<Paging> = {}) {
  const props: Paging = {
    panelKey: 'local/a',
    id: 'needs_you',
    revealTo: 0,
    loaded: 29,
    total: 29,
    onReadMore: null,
    folded: false,
    ...over
  }
  return renderHook((next: Partial<Paging>) => useBotItemGroupPaging({ ...props, ...next }), {
    initialProps: {}
  })
}

it('keeps each group as far open as it was left, per panel, once its list unmounts', () => {
  const list = open()
  expect(list.result.current.listed).toBe(5)
  act(() => list.result.current.showMore())
  expect(list.result.current.listed).toBe(13)
  list.unmount()

  // Back's row above the open end leaves it there; one past it opens the group down to it.
  expect(open({ revealTo: 3 }).result.current.listed).toBe(13)
  expect(open({ id: 'working' satisfies BotItemGroupId }).result.current.listed).toBe(5)
  expect(open({ panelKey: 'remote/a' }).result.current.listed).toBe(5)
  expect(open({ revealTo: 20 }).result.current.listed).toBe(20)

  pruneBotItemGroupRows(new Set(['remote/a']))
  expect(open().result.current.listed).toBe(5)
})

it('stays open while the rows are still loading, and starts over once folded', () => {
  const list = open()
  act(() => list.result.current.showMore())
  list.unmount()

  const back = open({ loaded: 0, total: 0 })
  back.rerender({ loaded: 29, total: 29 })
  expect(back.result.current.listed).toBe(13)
  back.rerender({ loaded: 29, total: 29, folded: true })
  back.unmount()
  expect(open().result.current.listed).toBe(5)
})

it('reads Closed back down to where it was open, once per page that adds rows', async () => {
  const list = open({ id: 'closed', loaded: 60, total: 90, revealTo: 58 })
  list.unmount()

  let reads = 0
  const onReadMore = async (): Promise<void> => void (reads += 1)
  const back = open({ id: 'closed', loaded: 50, total: 90, onReadMore })
  await act(async () => {})
  expect([reads, back.result.current.listed]).toEqual([1, 50])
  await act(async () => back.rerender({ loaded: 90 }))
  expect([reads, back.result.current.listed]).toEqual([1, 58])
})

it('keeps where Closed was open when reading back down to it fails', async () => {
  open({ id: 'closed', loaded: 60, total: 90, revealTo: 58 }).unmount()

  let reads = 0
  const onReadMore = async (): Promise<void> => {
    reads += 1
    throw new Error('offline')
  }
  const back = open({ id: 'closed', loaded: 50, total: 90, onReadMore })
  await act(async () => {})
  expect([reads, back.result.current.listed]).toEqual([1, 50])
  back.unmount()
  expect(open({ id: 'closed', loaded: 90, total: 90 }).result.current.listed).toBe(58)
})
