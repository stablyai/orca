// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { scrollSubsectionIntoView } from './settings-navigation-foundations'

type Box = { top: number; height: number }

function rect({ top, height }: Box): DOMRect {
  return new DOMRect(0, top, 200, height)
}

/** A one-entry rect list (happy-dom returns an empty one without layout). */
function oneRect(): DOMRectList {
  const list = document.createElement('div').getClientRects()
  return Object.assign(Object.create(Object.getPrototypeOf(list)), {
    length: 1,
    item: () => rect({ top: 0, height: 1 }),
    0: rect({ top: 0, height: 1 })
  })
}

/** A compact sub-page: content scroller, its back row at the top and one target `targetTop` px down. */
function subPage(options: { clientHeight: number; targetId: string; targetTop: number }) {
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientHeight', { value: options.clientHeight })
  Object.defineProperty(container, 'scrollHeight', { value: 4000 })
  container.scrollTop = 0
  container.getBoundingClientRect = () => rect({ top: 0, height: options.clientHeight })
  const scrollTo = vi.spyOn(container, 'scrollTo').mockImplementation(() => {})
  const backRow = document.createElement('div')
  backRow.setAttribute('data-settings-back-row', '')
  vi.spyOn(backRow, 'getClientRects').mockReturnValue(oneRect())
  backRow.getBoundingClientRect = () => rect({ top: 24, height: 28 })
  const target = document.createElement('div')
  target.id = options.targetId
  target.getBoundingClientRect = () => rect({ top: options.targetTop, height: 60 })
  container.append(backRow, target)
  document.body.append(container)
  return { container, scrollTo }
}

describe('scrollSubsectionIntoView on a compact sub-page', () => {
  afterEach(() => document.body.replaceChildren())

  it('arrives at the top, with the back row, when the target is fully visible from there', () => {
    const { container, scrollTo } = subPage({ clientHeight: 254, targetId: 'deep', targetTop: 120 })
    scrollSubsectionIntoView('deep', container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('gives a deeper target precedence over the back row in a short pane', () => {
    // A 53px pane: the old 160px floor scrolled to zero and left this target below the fold.
    const { container, scrollTo } = subPage({ clientHeight: 53, targetId: 'deep', targetTop: 150 })
    scrollSubsectionIntoView('deep', container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 134 })
  })

  it('arrives at the top for the sub-page’s own entry row, even when it does not fit below the back row', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 53,
      targetId: GENERAL_SETTING_ANCHORS.formatOnSave,
      targetTop: 76
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.formatOnSave, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('scrolls to a non-entry row further down the same sub-page (Auto save delay)', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: GENERAL_SETTING_ANCHORS.autoSaveDelay,
      targetTop: 765
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.autoSaveDelay, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 749 })
  })
})
