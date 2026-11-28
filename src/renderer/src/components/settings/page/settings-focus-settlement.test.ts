// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const overlays = vi.hoisted(() => {
  const liveOwners: HTMLElement[] = []
  return { liveOwners }
})

vi.mock('@/lib/overlay-interaction/overlay-focus-ownership', () => ({
  NON_OWNING_SURFACES: '[data-focus-behavior="page"]',
  getOverlayFocusOwners: () => overlays.liveOwners,
  isOverlayFocusSourceDismissed: (owner: HTMLElement) => !overlays.liveOwners.includes(owner),
  isRegisteredOverlayFocusOwner: () => true,
  overlayFocusContains: (owner: HTMLElement, target: Element) => owner.contains(target),
  subscribeOverlayCloses: () => () => {},
  subscribeOverlayFocusChanges: () => () => {}
}))
vi.mock('@/lib/overlay-interaction/visible-overlay', () => ({
  getVisibleOverlays: () => overlays.liveOwners
}))

import {
  createSettingsFocusSettlement,
  SETTINGS_FOCUS_DEADLINE_MS,
  type SettingsFocusSettlementDeps
} from './settings-focus-settlement'

/** A one-entry rect list (happy-dom returns an empty one without layout). */
function oneRect(): DOMRectList {
  const host = document.createElement('div')
  const list = host.getClientRects()
  return Object.assign(Object.create(Object.getPrototypeOf(list)), {
    length: 1,
    item: () => new DOMRect(0, 0, 10, 10),
    0: new DOMRect(0, 0, 10, 10)
  })
}

function visibleButton(label: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.textContent = label
  // happy-dom has no layout; the settlement only needs a non-empty rect list.
  vi.spyOn(button, 'getClientRects').mockReturnValue(oneRect())
  document.body.append(button)
  return button
}

function deps(overrides: Partial<SettingsFocusSettlementDeps> = {}): SettingsFocusSettlementDeps {
  return {
    isCurrent: () => true,
    isReady: () => true,
    destinationBusy: () => false,
    liveWatches: () => [],
    setProgressListener: () => {},
    scheduleCommit: () => {},
    ...overrides
  }
}

describe('createSettingsFocusSettlement', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    overlays.liveOwners = []
  })
  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })

  it('places focus on the first interactive candidate', () => {
    const target = visibleButton('target')
    const settlement = createSettingsFocusSettlement(deps())
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    expect(document.activeElement).toBe(target)
  })

  it('ignores requests after dispose: no guards, no timer, no focus', () => {
    const target = visibleButton('target')
    const addListener = vi.spyOn(document, 'addEventListener')
    const settlement = createSettingsFocusSettlement(deps())
    settlement.dispose()
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    settlement.evaluatePending()
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS + 1)
    expect(addListener).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(document.activeElement).not.toBe(target)
    addListener.mockRestore()
  })

  it('dispose releases a pending request’s guards and deadline', () => {
    const target = visibleButton('target')
    const removeListener = vi.spyOn(document, 'removeEventListener')
    const settlement = createSettingsFocusSettlement(deps({ destinationBusy: () => true }))
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    expect(vi.getTimerCount()).toBe(1)
    settlement.dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(removeListener).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
    expect(removeListener).toHaveBeenCalledWith('keydown', expect.any(Function), true)
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS + 1)
    expect(document.activeElement).not.toBe(target)
    removeListener.mockRestore()
  })

  it('at the deadline, bypasses destination work that never settles', () => {
    const target = visibleButton('target')
    const settlement = createSettingsFocusSettlement(deps({ destinationBusy: () => true }))
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    expect(document.activeElement).not.toBe(target)
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS)
    expect(document.activeElement).toBe(target)
  })

  it('at the deadline, leaves focus with an overlay that still has custody after an early blur', () => {
    const target = visibleButton('target')
    const owner = document.createElement('div')
    owner.setAttribute('role', 'dialog')
    document.body.append(owner)
    overlays.liveOwners = [owner]
    const settlement = createSettingsFocusSettlement(deps({ destinationBusy: () => true }))
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    // Focus has dropped to body while the dialog is still open.
    expect(document.activeElement).toBe(document.body)
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS)
    expect(document.activeElement).toBe(document.body)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('at the deadline, keeps newer focus the user placed', () => {
    const target = visibleButton('target')
    const newer = visibleButton('newer')
    const settlement = createSettingsFocusSettlement(deps({ destinationBusy: () => true }))
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    newer.focus()
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS)
    expect(document.activeElement).toBe(newer)
  })

  it('a stale token never places focus', () => {
    const target = visibleButton('target')
    let current = 1
    const settlement = createSettingsFocusSettlement(deps({ isCurrent: (t) => t === current }))
    current = 2
    settlement.request([() => ({ element: target })], { token: 1, inLayoutEffect: true })
    vi.advanceTimersByTime(SETTINGS_FOCUS_DEADLINE_MS)
    expect(document.activeElement).not.toBe(target)
  })
})
