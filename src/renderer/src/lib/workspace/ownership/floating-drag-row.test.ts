// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FloatingRowEvent,
  FloatingRowMessage
} from '../../../../../shared/window-ownership/floating-drag-row-contract'
import { isLeavingList, openFloatingDragRow, type FloatingDragRow } from './floating-drag-row'
import { dropOutsideWindow } from './window-drop'

const at = (x: number) => ({
  pointerType: 'mouse',
  clientX: x,
  clientY: 300,
  screenX: x,
  screenY: 300
})

/** Stands in for main: it shows on the first place, answers once, and hides when told. */
function startDrag(options: { answerLate?: boolean } = {}) {
  const frames = new Map<number, () => void>()
  let nextFrame = 1
  const requestFrame = (run: () => void): number => {
    frames.set(nextFrame, run)
    return nextFrame++
  }
  const frame = (): void => {
    const due = [...frames.values()]
    frames.clear()
    due.forEach((run) => run())
  }
  vi.stubGlobal('requestAnimationFrame', requestFrame)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))

  const copyDocument = document.implementation.createHTMLDocument()
  Object.defineProperty(copyDocument, 'fonts', { value: { ready: Promise.resolve() } })
  const child = {
    document: copyDocument,
    closed: false,
    requestAnimationFrame: (run: () => void) => queueMicrotask(run),
    close: () => {
      child.closed = true
      main.visible = false
    }
  }
  vi.spyOn(window, 'open').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed members are used.
    child as unknown as Window
  )

  const preview = document.createElement('div')
  document.body.append(preview)
  const main: { visible: boolean; sent: FloatingRowMessage[] } = { visible: false, sent: [] }
  let listener: ((event: FloatingRowEvent) => void) | null = null
  const owed: FloatingRowEvent[] = []
  const answer = (): void => owed.splice(0).forEach((event) => listener?.(event))
  const api = {
    send: (message: FloatingRowMessage) => {
      main.sent.push(message)
      if (message.type === 'place' && !main.visible) {
        main.visible = true
        owed.push({ type: 'shown', drag: message.drag })
        if (!options.answerLate) {
          answer()
        }
      } else if (message.type === 'hide') {
        main.visible = false
      }
    },
    onEvent: (callback: (event: FloatingRowEvent) => void) => {
      listener = callback
      return () => {
        listener = null
      }
    }
  }
  const lifted = {
    preview,
    offsetX: 120,
    offsetY: 20,
    left: 8,
    width: 240,
    height: 40,
    scale: 1.015
  }
  const row: FloatingDragRow = openFloatingDragRow(at(100), lifted, api)
  return {
    main,
    preview,
    lifted,
    row,
    frame,
    answer,
    drag: () => main.sent[0]?.drag ?? 0,
    tell: (event: FloatingRowEvent) => listener?.(event),
    move: (x: number) => row.move(at(x)),
    painted: () => vi.waitFor(() => expect(main.sent.length).toBeGreaterThan(0)),
    copyShown: () =>
      child.document.body.firstElementChild
        ?.getAttribute('style')
        ?.includes('visibility: hidden') !== true,
    pageRow: () => preview.style.visibility !== 'hidden'
  }
}

describe('floating drag row', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('innerHeight', 800)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('shows one row after a quick turn back inside and out again', async () => {
    const drag = startDrag()
    drag.move(79)
    await drag.painted()
    drag.frame()
    expect([drag.pageRow(), drag.main.visible]).toEqual([false, true])

    drag.move(130)
    drag.frame()
    drag.move(70)
    drag.move(65)
    expect([drag.pageRow(), drag.main.visible]).toEqual([false, true])
    drag.frame()
    drag.frame()
    expect([drag.pageRow(), drag.main.visible]).toEqual([false, true])
  })

  it('settles on exactly one row after any run of moves, frames and late answers', async () => {
    let seed = 7
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let run = 0; run < 40; run += 1) {
      const drag = startDrag({ answerLate: true })
      drag.move(60)
      await drag.painted()
      let x = 60
      for (let step = 0; step < 60; step += 1) {
        const pick = random()
        if (pick < 0.5) {
          x = random() < 0.5 ? 60 : 140
          drag.move(x)
        } else if (pick < 0.8) {
          drag.frame()
        } else {
          drag.answer()
        }
        expect(drag.pageRow() || drag.main.visible).toBe(true)
      }
      for (let settle = 0; settle < 4; settle += 1) {
        drag.answer()
        drag.frame()
      }
      expect([drag.pageRow(), drag.main.visible], `run ${run}`).toEqual(
        x === 60 ? [false, true] : [true, false]
      )
      drag.row.close()
      expect([drag.pageRow(), drag.main.visible]).toEqual([true, false])
    }
  })

  it('shows the page row at once when its window is lost, but not for another drag', async () => {
    const drag = startDrag()
    drag.move(60)
    await drag.painted()
    drag.frame()
    drag.tell({ type: 'closed', drag: drag.drag() - 1 })
    expect(drag.pageRow()).toBe(false)
    drag.tell({ type: 'closed', drag: drag.drag() })
    expect(drag.pageRow()).toBe(true)
    const sent = drag.main.sent.length
    drag.move(50)
    drag.frame()
    expect([drag.pageRow(), drag.main.sent.length]).toEqual([true, sent])
  })

  it('stays where it was let go until the drop is answered', async () => {
    const drag = startDrag()
    drag.move(60)
    await drag.painted()
    drag.frame()
    const settled = Promise.withResolvers<void>()
    drag.row.close({ releasedAt: at(60), sent: new Promise(() => {}), settled: settled.promise })
    await Promise.resolve()
    expect(drag.main.visible).toBe(true)
    settled.resolve()
    await vi.waitFor(() => expect(drag.main.visible).toBe(false))
  })

  it.each(['before', 'after'])(
    'waits where it was let go, far from the last move, when it paints %s that',
    async (painted) => {
      vi.stubGlobal('api', { ownership: { dropTarget: () => new Promise(() => {}) } })
      const drag = startDrag()
      drag.move(1100)
      if (painted === 'before') {
        await drag.painted()
      }
      const drop = dropOutsideWindow(new PointerEvent('pointerup', at(1240)), () => undefined)
      drag.row.close(drop || undefined)
      await drag.painted()
      expect(drag.main.sent.at(-1)).toMatchObject({
        type: 'place',
        pointer: { x: 1240, y: 300 },
        released: true
      })
    }
  )

  it('drops a refusal once the move is sent, and not before', async () => {
    const drag = startDrag()
    drag.move(60)
    await drag.painted()
    drag.tell({ type: 'outcome', drag: drag.drag(), outcome: 'refused' })
    const sent = Promise.withResolvers<void>()
    drag.row.close({ releasedAt: at(60), sent: sent.promise, settled: new Promise(() => {}) })
    drag.tell({ type: 'outcome', drag: drag.drag(), outcome: 'moves' })
    expect(drag.copyShown()).toBe(false)
    sent.resolve()
    await vi.waitFor(() => expect(drag.copyShown()).toBe(true))
  })

  it('uncovers the title when nesting starts under a still pointer', async () => {
    const drag = startDrag()
    drag.move(79)
    await drag.painted()
    drag.frame()
    drag.preview.dataset.worktreeSidebarNesting = 'true'
    drag.row.nestingChanged()
    drag.frame()
    drag.frame()
    expect([drag.pageRow(), drag.main.visible]).toEqual([true, false])
  })

  it('reads no layout to decide that a row stays in its list', () => {
    const preview = document.createElement('div')
    const read = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    const lifted = {
      preview,
      offsetX: 120,
      offsetY: 20,
      left: 8,
      width: 240,
      height: 40,
      scale: 1.015,
      listRect: new DOMRect(0, 0, 256, 800)
    }
    const at = (clientX: number) => ({
      pointerType: 'mouse',
      clientX,
      clientY: 300,
      screenX: 0,
      screenY: 0
    })
    expect([200, 81, 79, 260].map((x) => isLeavingList(at(x), lifted))).toEqual([
      false,
      false,
      true,
      true
    ])
    expect(read).not.toHaveBeenCalled()
  })
})
