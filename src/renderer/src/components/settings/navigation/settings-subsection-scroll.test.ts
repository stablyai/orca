// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GENERAL_SETTING_ANCHORS,
  GENERAL_SUB_PAGE_ENTRY_ANCHORS,
  generalSubPageEntryTargetId
} from '../general/general-setting-anchors'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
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
function subPage(options: {
  clientHeight: number
  targetId: string
  targetTop: number
  targetHeight?: number
  backRow?: boolean
}) {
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
  target.getBoundingClientRect = () =>
    rect({ top: options.targetTop, height: options.targetHeight ?? 60 })
  container.append(...(options.backRow === false ? [] : [backRow]), target)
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

  for (const [page, firstRow] of GENERAL_SUB_PAGE_ENTRY_ANCHORS) {
    it(`${page}: a hit on the page title arrives at the top, even when its first row does not fit`, () => {
      const { container, scrollTo } = subPage({
        clientHeight: 53,
        targetId: firstRow,
        targetTop: 76
      })
      scrollSubsectionIntoView(generalSubPageEntryTargetId(page), container)
      expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
    })

    it(`${page}: an explicit search or deep link to the first row is revealed in a short pane`, () => {
      // The back row can't fit with this row below it; the row wins and lands inside the 53px pane.
      const { container, scrollTo } = subPage({
        clientHeight: 53,
        targetId: firstRow,
        targetTop: 76
      })
      scrollSubsectionIntoView(firstRow, container)
      expect(scrollTo).toHaveBeenCalledWith({ top: 60 })
    })

    it(`${page}: the title target and the first row open the same sub-page`, () => {
      expect(resolveGeneralSubPage(generalSubPageEntryTargetId(page))).toBe(page)
      expect(resolveGeneralSubPage(firstRow)).toBe(page)
    })
  }

  it('an explicit first row that fits below the back row still arrives at the top', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: GENERAL_SETTING_ANCHORS.formatOnSave,
      targetTop: 76
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.formatOnSave, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('an explicit first row that fits the pane but not below the back row is revealed whole, control included', () => {
    // Format on save (192.5px) in a 254px pane at 600x900 @249%: from the top only its prose would show.
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: GENERAL_SETTING_ANCHORS.formatOnSave,
      targetTop: 106.6,
      targetHeight: 192.5
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.formatOnSave, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 90.6 })
  })

  it('a row that only just fits keeps a smaller lead, so its bottom stays in view', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: 'snug',
      targetTop: 300,
      targetHeight: 245
    })
    scrollSubsectionIntoView('snug', container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 291 })
  })

  it('a target taller than the pane keeps the top and the back row once it fills half the pane from there', () => {
    // The Open in apps row (315px) in a 254px pane, as from the workspace Open in menu's deep link.
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: 'tall',
      targetTop: 106,
      targetHeight: 315
    })
    scrollSubsectionIntoView('tall', container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('a taller target that shows less than half the pane from the top is revealed', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 254,
      targetId: 'tall',
      targetTop: 200,
      targetHeight: 315
    })
    scrollSubsectionIntoView('tall', container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 184 })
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

  it('wide (no back row): a hit on a sub-page title still opens the page at its top', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 776,
      targetId: GENERAL_SETTING_ANCHORS.formatOnSave,
      targetTop: 55,
      backRow: false
    })
    scrollSubsectionIntoView(generalSubPageEntryTargetId('editor'), container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('wide (no back row): an explicit first-row hit keeps the ordinary 16px offset', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 776,
      targetId: GENERAL_SETTING_ANCHORS.formatOnSave,
      targetTop: 55,
      backRow: false
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.formatOnSave, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 39 })
  })

  it('wide (no back row): any other row keeps its 16px offset', () => {
    const { container, scrollTo } = subPage({
      clientHeight: 776,
      targetId: GENERAL_SETTING_ANCHORS.autoSaveDelay,
      targetTop: 400,
      backRow: false
    })
    scrollSubsectionIntoView(GENERAL_SETTING_ANCHORS.autoSaveDelay, container)
    expect(scrollTo).toHaveBeenCalledWith({ top: 384 })
  })
})
