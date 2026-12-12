// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSettingsInteractionController } from './use-settings-interaction-controller'
import { useSettingsNavigationActions } from './settings-view-model'

// The controller reads the store only for AI-settings writes, which these tests never make.
vi.mock('../../../store/index', () => ({ useAppStore: { getState: () => ({ settings: null }) } }))
vi.mock('../appearance/fonts/installed-font-list', () => ({
  listInstalledFontFamilies: () => Promise.resolve([]),
  setInstalledFontsUnavailable: () => {}
}))

/** A confirm whose answer the test delivers; it ignores abort, like a dialog answered while it exits. */
function heldConfirm() {
  const answers: ((answer: boolean) => void)[] = []
  const confirm = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        answers.push(resolve)
      })
  )
  return {
    confirm,
    answer: (value: boolean) => answers.shift()?.(value),
    open: () => answers.length
  }
}

/** One Settings visit: the interaction controller plus the navigation actions built on it, with a dirty AI draft. */
function mountVisit(confirm: ReturnType<typeof heldConfirm>['confirm']) {
  const effects = {
    closeSettingsPage: vi.fn(),
    setSourceControlAiPromptDiscardSignal: vi.fn(),
    setHasUnsavedCommitPromptChanges: vi.fn(),
    setHasUnsavedBranchPromptChanges: vi.fn(),
    setHasUnsavedChatPromptChanges: vi.fn(),
    setSettingsSearchQuery: vi.fn(),
    setActiveSectionId: vi.fn(),
    setPendingNavRequestTick: vi.fn(),
    setHighlightedSettingsTarget: vi.fn(),
    setGeneralSubPage: vi.fn(),
    setMcpServerSubPage: vi.fn(),
    setProjectSubPage: vi.fn(),
    releaseNativeAccounts: vi.fn()
  }
  const hook = renderHook(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retirement paths read only these fields.
    const interactions = useSettingsInteractionController({
      closeSettingsPage: effects.closeSettingsPage,
      confirm,
      hasUnsavedBranchPromptChanges: false,
      hasUnsavedChatPromptChanges: false,
      hasUnsavedCommitPromptChanges: true,
      highlightedSettingsTarget: null,
      setFontSuggestions: vi.fn(),
      setHasUnsavedBranchPromptChanges: effects.setHasUnsavedBranchPromptChanges,
      setHasUnsavedChatPromptChanges: effects.setHasUnsavedChatPromptChanges,
      setHasUnsavedCommitPromptChanges: effects.setHasUnsavedCommitPromptChanges,
      setHighlightedSettingsTarget: effects.setHighlightedSettingsTarget,
      setSettingsSearchQuery: effects.setSettingsSearchQuery,
      setSourceControlAiPromptDiscardSignal: effects.setSourceControlAiPromptDiscardSignal,
      settings: null,
      updateSettingsOrThrow: vi.fn(() => Promise.resolve())
    } as unknown as Parameters<typeof useSettingsInteractionController>[0])
    const navigation = useSettingsNavigationActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the navigation paths read only these fields.
      {
        activeSectionId: 'general',
        generalSubPage: null,
        settingsProjectList: [],
        settingsNavigationTarget: null,
        setActiveSectionId: effects.setActiveSectionId,
        setGeneralSubPage: effects.setGeneralSubPage,
        setHighlightedSettingsTarget: effects.setHighlightedSettingsTarget,
        setMcpServerSubPage: effects.setMcpServerSubPage,
        setProjectSubPage: effects.setProjectSubPage,
        setPendingNavRequestTick: effects.setPendingNavRequestTick,
        setSettingsSearchQuery: effects.setSettingsSearchQuery,
        settingsSearchQuery: 'theme',
        releaseNativeAccounts: effects.releaseNativeAccounts
      } as unknown as Parameters<typeof useSettingsNavigationActions>[0],
      interactions
    )
    return { interactions, navigation }
  })
  const effectCalls = () =>
    Object.fromEntries(Object.entries(effects).map(([name, fn]) => [name, fn.mock.calls.length]))
  return { hook, effects, effectCalls }
}

const NO_EFFECTS = {
  closeSettingsPage: 0,
  setSourceControlAiPromptDiscardSignal: 0,
  setHasUnsavedCommitPromptChanges: 0,
  setHasUnsavedBranchPromptChanges: 0,
  setHasUnsavedChatPromptChanges: 0,
  setSettingsSearchQuery: 0,
  setActiveSectionId: 0,
  setPendingNavRequestTick: 0,
  setHighlightedSettingsTarget: 0,
  setGeneralSubPage: 0,
  setMcpServerSubPage: 0,
  setProjectSubPage: 0,
  releaseNativeAccounts: 0
}

type Start = (visit: ReturnType<typeof mountVisit>['hook']['result']['current']) => Promise<unknown>

const PATHS: [string, Start][] = [
  ['direct close', (v) => v.interactions.closeSettingsPageWithPromptGuard()],
  ['wide pane pick', (v) => v.navigation.scrollToSection('appearance')],
  [
    'wide search result',
    (v) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a search result is read only for its section id and target id.
      v.navigation.openSettingsSearchResult({
        section: { id: 'appearance' },
        targetId: 'appearance-theme'
      } as never)
  ],
  ['computer use from Browser', (v) => v.navigation.openComputerUseFromBrowser()]
]

afterEach(() => {
  cleanup()
})

describe('a Settings visit retires its pending discard prompts', () => {
  for (const [name, start] of PATHS) {
    for (const answer of [true, false]) {
      it(`${name}: an old ${answer ? 'Discard' : 'Cancel'} after a forced close reaches neither visit`, async () => {
        const held = heldConfirm()
        const old = mountVisit(held.confirm)
        let pending: Promise<unknown> = Promise.resolve()
        act(() => {
          pending = start(old.hook.result.current)
        })
        expect(held.open()).toBe(1)
        // Forced close (not through the guard), then a populated successor visit opens.
        old.hook.unmount()
        const successor = mountVisit(heldConfirm().confirm)
        await act(async () => {
          held.answer(answer)
          await pending
        })
        expect(old.effectCalls()).toEqual(NO_EFFECTS)
        expect(successor.effectCalls()).toEqual(NO_EFFECTS)
      })
    }

    it(`${name}: a Discard answered in the same tick as the forced close still does nothing`, async () => {
      const held = heldConfirm()
      const old = mountVisit(held.confirm)
      let pending: Promise<unknown> = Promise.resolve()
      act(() => {
        pending = start(old.hook.result.current)
      })
      held.answer(true)
      old.hook.unmount()
      await act(async () => {
        await pending
      })
      expect(old.effectCalls()).toEqual(NO_EFFECTS)
    })
  }

  it('live Discard still discards and closes; live Cancel keeps the draft and Settings', async () => {
    const held = heldConfirm()
    const visit = mountVisit(held.confirm)
    let pending: Promise<unknown> = Promise.resolve()
    act(() => {
      pending = visit.hook.result.current.interactions.closeSettingsPageWithPromptGuard()
    })
    await act(async () => {
      held.answer(false)
      await pending
    })
    expect(visit.effectCalls()).toEqual(NO_EFFECTS)
    act(() => {
      pending = visit.hook.result.current.interactions.closeSettingsPageWithPromptGuard()
    })
    await act(async () => {
      held.answer(true)
      await pending
    })
    expect(visit.effects.setSourceControlAiPromptDiscardSignal).toHaveBeenCalledTimes(1)
    expect(visit.effects.setHasUnsavedCommitPromptChanges).toHaveBeenCalledWith(false)
    expect(visit.effects.closeSettingsPage).toHaveBeenCalledTimes(1)
  })

  it('live Discard on a wide pane pick navigates and clears the query', async () => {
    const held = heldConfirm()
    const visit = mountVisit(held.confirm)
    let pending: Promise<unknown> = Promise.resolve()
    act(() => {
      pending = visit.hook.result.current.navigation.scrollToSection('appearance')
    })
    await act(async () => {
      held.answer(true)
      await pending
    })
    expect(visit.effects.setActiveSectionId).toHaveBeenCalledWith('appearance')
    expect(visit.effects.setSettingsSearchQuery).toHaveBeenCalledWith('')
    expect(visit.effects.setSourceControlAiPromptDiscardSignal).toHaveBeenCalledTimes(1)
  })
})
