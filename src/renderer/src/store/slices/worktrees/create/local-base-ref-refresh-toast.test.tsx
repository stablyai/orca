// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LocalBaseRefRefreshResult } from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import { showLocalBaseRefRefreshToast } from './local-base-ref-refresh-toast'
import { isLocalOnlyCardPinned } from './local-base-ref-local-only-toast'

type Launch = { onSettled: (started: boolean) => void }
const launches = vi.hoisted((): Launch[] => [])
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorktree: () => true
}))
vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-create', () => ({
  createNewTerminalTab: (_worktreeId: string, _tab: unknown, options: Launch) =>
    launches.push(options)
}))

const REFRESH: LocalBaseRefRefreshResult = {
  status: 'skipped_not_fast_forward',
  baseRef: 'origin/main',
  localBranch: 'main'
}
const SHALLOW: LocalBaseRefRefreshResult = { ...REFRESH, shallowHistory: true }
const REFRESH_TITLE = 'main not updated'
const SHALLOW_TITLE = 'Local main not updated: shallow clone'

function show(result: LocalBaseRefRefreshResult): void {
  showLocalBaseRefRefreshToast(
    result,
    { id: 'wt', repoId: 'repo', displayName: 'feature', branch: 'feature', path: '/w' },
    { updateSettings: async () => {} }
  )
}

function settle(): void {
  // Sonner applies dismissals a frame later and removes toasts after an exit timer.
  for (let i = 0; i < 3; i++) {
    act(() => vi.advanceTimersByTime(1000))
  }
}

function shownTitles(): string[] {
  // The card lays its title out in parts and names the whole title on hover; sonner's info toast is plain text.
  return [
    ...screen.queryAllByTitle(REFRESH_TITLE).map(() => REFRESH_TITLE),
    ...screen.queryAllByText(SHALLOW_TITLE).map(() => SHALLOW_TITLE)
  ]
}

let resizeCallbacks: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  resizeCallbacks = []
  launches.length = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback)
      }
      observe(): void {}
      disconnect(): void {}
    }
  )
  render(
    <TooltipProvider>
      <Toaster closeButton />
    </TooltipProvider>
  )
})
afterEach(() => {
  // Why settle, not runAllTimers: sonner's removal needs React effects between its frame and timer.
  // Why: the in-flight unshallow guard is module state, so finish every launch.
  act(() => launches.forEach((launch) => launch.onSettled(true)))
  act(() => toast.dismiss())
  settle()
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('local base ref refresh toast', () => {
  // First: module state is shared across tests, and this race needs a target with no history.
  it('keeps the latest result when the wall clock jumps past pending frames', () => {
    act(() => {
      show(REFRESH)
      show(SHALLOW)
      vi.setSystemTime(Date.now() + 2000)
      show(REFRESH)
    })
    settle()
    expect(shownTitles()).toEqual([REFRESH_TITLE])
  })

  it.each([
    [[REFRESH, SHALLOW, REFRESH], REFRESH_TITLE],
    [[SHALLOW, REFRESH, SHALLOW], SHALLOW_TITLE],
    [[REFRESH, REFRESH], REFRESH_TITLE]
  ])('keeps exactly the latest variant after rapid results', (results, expected) => {
    act(() => results.forEach(show))
    settle()
    expect(shownTitles()).toEqual([expected])
  })

  it.each([REFRESH, SHALLOW])(
    'shows a result that arrives while the closed toast is still leaving',
    (result) => {
      act(() => show(result))
      act(() => vi.advanceTimersByTime(0))
      act(() => {
        fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0])
        show(result)
      })
      settle()
      expect(shownTitles()).toHaveLength(1)
    }
  )

  it('shows a result that arrives while a swiped-away toast is still leaving', () => {
    act(() => show(SHALLOW))
    act(() => vi.advanceTimersByTime(0))
    const toastElement = document.querySelector<HTMLElement>('[data-sonner-toast]')!
    toastElement.setPointerCapture = () => {}
    // Two moves: sonner locks the swipe direction on the first and applies it on the next render.
    act(() => fireEvent.pointerDown(toastElement, { clientX: 0, clientY: 0, pointerId: 1 }))
    act(() => fireEvent.pointerMove(toastElement, { clientX: 0, clientY: 100, pointerId: 1 }))
    act(() => fireEvent.pointerMove(toastElement, { clientX: 0, clientY: 200, pointerId: 1 }))
    act(() => fireEvent.pointerUp(toastElement, { clientX: 0, clientY: 200, pointerId: 1 }))
    expect(toastElement.getAttribute('data-removed')).toBe('true')
    act(() => show(SHALLOW))
    settle()
    expect(shownTitles()).toEqual([SHALLOW_TITLE])
  })

  it('shows the latest result that arrives while a closed toast is leaving, despite late timers', () => {
    act(() => show(SHALLOW))
    act(() => vi.advanceTimersByTime(0))
    act(() => fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]))
    // Late timers and frames: the clock jumps while sonner has not removed the closed toast yet.
    act(() => {
      vi.setSystemTime(Date.now() + 10_000)
      show(SHALLOW)
      show(REFRESH)
    })
    settle()
    expect(shownTitles()).toEqual([REFRESH_TITLE])
  })

  it('keeps one history entry per target across repeated results and close cycles', () => {
    const ownEntries = (): number =>
      toast
        .getHistory()
        .filter((entry) => String(entry.id).startsWith('local-base-ref-refresh-failed:')).length
    for (let i = 0; i < 50; i++) {
      act(() => show(i % 2 ? SHALLOW : REFRESH))
    }
    settle()
    expect(ownEntries()).toBe(1)
    for (let i = 0; i < 20; i++) {
      act(() => fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]))
      act(() => show(i % 2 ? REFRESH : SHALLOW))
      settle()
    }
    expect(ownEntries()).toBe(1)
    expect(shownTitles()).toEqual([REFRESH_TITLE])
    act(() => fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]))
    settle()
    expect(ownEntries()).toBe(0)
    expect(shownTitles()).toEqual([])
  })

  it('re-renders the latest result when an older card reports a resize late', () => {
    act(() => show(REFRESH))
    act(() => vi.advanceTimersByTime(0))
    const olderCardResize = resizeCallbacks.at(-1)!
    act(() => show(SHALLOW))
    act(() => vi.advanceTimersByTime(0))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120)
    act(() => olderCardResize())
    settle()
    expect(shownTitles()).toEqual([SHALLOW_TITLE])
  })

  async function clickUnshallow(): Promise<void> {
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Unshallow' })))
    await act(() => vi.dynamicImportSettled())
  }

  it('runs one unshallow per target, even from a re-shown toast', async () => {
    act(() => show(SHALLOW))
    act(() => vi.advanceTimersByTime(0))
    await clickUnshallow()
    act(() => fireEvent.click(screen.getAllByRole('button', { name: /^Close/ })[0]))
    act(() => show(SHALLOW))
    settle()
    await clickUnshallow()
    expect(launches).toHaveLength(1)
  })

  it('keeps a newer result shown in place when an earlier unshallow finishes', async () => {
    act(() => show(SHALLOW))
    act(() => vi.advanceTimersByTime(0))
    await clickUnshallow()
    act(() => show(REFRESH))
    act(() => launches[0].onSettled(true))
    settle()
    expect(shownTitles()).toEqual([REFRESH_TITLE])
  })

  it('shows a result that arrives while the closed card is still leaving', () => {
    act(() => show(REFRESH))
    act(() => vi.advanceTimersByTime(0))
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      show(REFRESH)
    })
    settle()
    expect(shownTitles()).toEqual([REFRESH_TITLE])
  })

  describe('local-only Sync card', () => {
    const LOCAL_ONLY: LocalBaseRefRefreshResult = {
      ...REFRESH,
      localOnly: {
        commits: 2,
        localOid: '1111111111111111111111111111111111111111',
        remoteOid: '2222222222222222222222222222222222222222'
      }
    }
    const targetFor = (repoId: string) => `local-base-ref-refresh-failed:local:${repoId}:main`

    function showFor(
      repoId: string,
      result: LocalBaseRefRefreshResult,
      updateSettings: () => Promise<void> = async () => {}
    ): void {
      showLocalBaseRefRefreshToast(
        result,
        { id: 'wt', repoId, displayName: 'feature', branch: 'feature', path: '/w' },
        { updateSettings, runtimeTarget: { kind: 'local' } }
      )
    }

    /** The click handler React bound to this element, read back so a test can run it after the card changes. */
    function reactClickHandler(element: HTMLElement): (() => void) | undefined {
      for (const [key, props] of Object.entries(element)) {
        if (
          key.startsWith('__reactProps') &&
          typeof props === 'object' &&
          props !== null &&
          'onClick' in props &&
          typeof props.onClick === 'function'
        ) {
          const onClick = props.onClick
          return () => onClick()
        }
      }
      return undefined
    }

    /** The host's answers, one deferred reply per runtime call. */
    function stubHost(): { calls: string[]; answer: (result: unknown) => void } {
      const calls: string[] = []
      const replies: ((value: unknown) => void)[] = []
      vi.stubGlobal('api', {
        runtime: {
          call: ({ method }: { method: string }) => {
            calls.push(method)
            return new Promise((resolve) => replies.push(resolve))
          }
        }
      })
      return {
        calls,
        answer: (result) =>
          replies.shift()?.({ id: 'host', ok: true, result, _meta: { runtimeId: 'host' } })
      }
    }

    it('keeps the synced card when an earlier Stop checking settles after it', async () => {
      const host = stubHost()
      let finishSettings: () => void = () => {}
      const updateSettings = () =>
        new Promise<void>((resolve) => {
          finishSettings = resolve
        })
      act(() => showFor('repo-stop', LOCAL_ONLY, updateSettings))
      act(() => vi.advanceTimersByTime(0))
      act(() => fireEvent.click(screen.getByRole('button', { name: REFRESH_TITLE })))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Stop checking main' })))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Sync' })))
      await act(async () => host.answer({ status: 'synced', backupBranch: 'main-backup' }))
      // The settings write the old card started finishes only now, and its close must not land.
      await act(async () => finishSettings())
      settle()

      expect(host.calls).toEqual(['git.syncLocalBaseBranch'])
      expect(screen.queryAllByTitle('main synced')).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
      expect(isLocalOnlyCardPinned(targetFor('repo-stop'))).toBe(true)
    })

    // An Undo whose post-write probe could not call it clean stays until closed; a clean one leaves on its own.
    it.each([
      { checkedOutAfter: true, pinned: true },
      { checkedOutAfter: undefined, pinned: false }
    ])('keeps a restored card up only when it warns (%o)', async ({ checkedOutAfter, pinned }) => {
      const host = stubHost()
      const repoId = `repo-undo-${pinned}`
      act(() => showFor(repoId, LOCAL_ONLY))
      act(() => vi.advanceTimersByTime(0))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Sync' })))
      await act(async () => host.answer({ status: 'synced', backupBranch: 'main-backup' }))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
      await act(async () =>
        host.answer({ status: 'restored', backupBranch: 'main-backup', checkedOutAfter })
      )
      settle()

      expect(host.calls).toEqual(['git.syncLocalBaseBranch', 'git.undoLocalBaseBranchSync'])
      expect(screen.queryAllByTitle('main restored')).toHaveLength(1)
      expect(isLocalOnlyCardPinned(targetFor(repoId))).toBe(pinned)
      // The details open on the in-place undoing -> restored switch; a clean restore has none and no chevron.
      expect(screen.queryAllByTitle('Check git status on main before committing.')).toHaveLength(
        pinned ? 1 : 0
      )
      expect(
        screen.queryByRole('button', { name: 'main restored' })?.getAttribute('aria-expanded')
      ).toBe(pinned ? 'true' : undefined)

      // A later create's result for the same branch.
      act(() => showFor(repoId, REFRESH))
      settle()
      expect(shownTitles()).toEqual(pinned ? [] : [REFRESH_TITLE])

      if (pinned) {
        act(() => vi.advanceTimersByTime(60_000))
        expect(screen.queryAllByTitle('main restored')).toHaveLength(1)
        act(() => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
        settle()
        expect(isLocalOnlyCardPinned(targetFor(repoId))).toBe(false)
        act(() => showFor(repoId, REFRESH))
        settle()
        expect(shownTitles()).toEqual([REFRESH_TITLE])
      }
    })

    it('lets a clean restored card close on its own', async () => {
      const host = stubHost()
      act(() => showFor('repo-undo-clean', LOCAL_ONLY))
      act(() => vi.advanceTimersByTime(0))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Sync' })))
      await act(async () => host.answer({ status: 'synced', backupBranch: 'main-backup' }))
      act(() => fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
      await act(async () => host.answer({ status: 'restored', backupBranch: 'main-backup' }))
      settle()
      expect(screen.queryAllByTitle('main restored')).toHaveLength(1)

      act(() => vi.advanceTimersByTime(10_000))
      settle()

      expect(screen.queryAllByTitle('main restored')).toHaveLength(0)
    })

    it('ignores a Sync from a card that a newer result of another kind replaced', () => {
      const host = stubHost()
      act(() => showFor('repo-replaced', LOCAL_ONLY))
      act(() => vi.advanceTimersByTime(0))
      // The old card's own handler, as a late click on it would run it.
      const oldClick = reactClickHandler(screen.getByRole('button', { name: 'Sync' }))
      expect(typeof oldClick).toBe('function')

      act(() => showFor('repo-replaced', REFRESH))
      settle()
      act(() => oldClick?.())

      expect(host.calls).toEqual([])
      expect(shownTitles()).toEqual([REFRESH_TITLE])
      expect(isLocalOnlyCardPinned(targetFor('repo-replaced'))).toBe(false)
    })
  })
})
