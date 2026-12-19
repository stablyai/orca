// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { LocalBaseRefUpdateSuggestion } from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import {
  resetLocalBaseRefSuggestionSessionForTests,
  showLocalBaseRefUpdateSuggestionToast
} from './local-base-ref-suggestion-toast'

const SUGGESTION: LocalBaseRefUpdateSuggestion = {
  baseRef: 'origin/main',
  localBranch: 'main',
  behind: 12
}

function settle(): void {
  for (let i = 0; i < 3; i++) {
    act(() => vi.advanceTimersByTime(1000))
  }
}

function flushMount(): void {
  act(() => vi.advanceTimersByTime(50))
}

beforeEach(() => {
  vi.useFakeTimers()
  render(<Toaster closeButton />)
})

afterEach(() => {
  act(() => toast.dismiss())
  settle()
  cleanup()
  resetLocalBaseRefSuggestionSessionForTests()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('local base ref suggestion toast state machine', () => {
  it('hides for the session on Not now without persisting permanent dismissal', () => {
    const writes: Partial<GlobalSettings>[] = []
    const settings = getDefaultSettings('')

    act(() => {
      showLocalBaseRefUpdateSuggestionToast(SUGGESTION, {
        updateSettings: async (updates) => {
          writes.push(updates)
        },
        getSettings: () => settings,
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      })
    })
    flushMount()

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    settle()

    expect(screen.queryByText('Keep main up to date?')).toBeNull()
    expect(writes).toEqual([])

    // The next workspace created this session does not ask again.
    act(() => {
      showLocalBaseRefUpdateSuggestionToast(SUGGESTION, {
        updateSettings: async () => {},
        getSettings: () => settings,
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      })
    })
    flushMount()
    expect(screen.queryByText('Keep main up to date?')).toBeNull()
  })

  it('persists permanent dismissal on corner X click', () => {
    const writes: Partial<GlobalSettings>[] = []
    const settings = getDefaultSettings('')

    act(() => {
      showLocalBaseRefUpdateSuggestionToast(SUGGESTION, {
        updateSettings: async (updates) => {
          writes.push(updates)
        },
        getSettings: () => settings,
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      })
    })
    flushMount()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    settle()

    expect(screen.queryByText('Keep main up to date?')).toBeNull()
    expect(writes).toEqual([{ localBaseRefSuggestionDismissed: true }])
  })

  it('blocks X and Not now while saving and does not resurrect after external dismiss', async () => {
    const writes: Partial<GlobalSettings>[] = []
    const settings = getDefaultSettings('')
    let resolveSave!: () => void

    act(() => {
      showLocalBaseRefUpdateSuggestionToast(SUGGESTION, {
        updateSettings: (updates) => {
          writes.push(updates)
          return new Promise<void>((resolve) => {
            resolveSave = () => {
              if (updates.refreshLocalBaseRefOnWorktreeCreate) {
                settings.refreshLocalBaseRefOnWorktreeCreate = true
              }
              resolve()
            }
          })
        },
        getSettings: () => settings,
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      })
    })
    flushMount()

    fireEvent.click(screen.getByRole('button', { name: 'Keep up to date' }))

    expect(screen.getByRole('button', { name: 'Dismiss' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Not now' }).hasAttribute('disabled')).toBe(true)

    // External dismiss (e.g. swipe) while save is in flight must not persist declined or resurrect confirmation.
    act(() => toast.dismiss())
    settle()
    expect(writes).toEqual([{ refreshLocalBaseRefOnWorktreeCreate: true }])

    await act(async () => {
      resolveSave()
      await Promise.resolve()
    })
    settle()

    expect(screen.queryByText('Auto-sync is on')).toBeNull()
  })

  it('transitions in-place to confirmation and opens host-scoped settings without declining', async () => {
    const writes: Partial<GlobalSettings>[] = []
    const settings = getDefaultSettings('')
    let openedPage = false
    let openedTarget: unknown = null

    act(() => {
      showLocalBaseRefUpdateSuggestionToast(SUGGESTION, {
        updateSettings: async (updates) => {
          writes.push(updates)
          Object.assign(settings, updates)
        },
        getSettings: () => settings,
        openSettingsPage: () => {
          openedPage = true
        },
        openSettingsTarget: (target) => {
          openedTarget = target
        },
        settingsHostScope: { kind: 'environment', environmentId: 'env-1' }
      })
    })
    flushMount()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Keep up to date' }))
      await Promise.resolve()
    })
    flushMount()

    expect(screen.getByText('Auto-sync is on')).toBeTruthy()
    expect(screen.getByText(/Quibo updates main when you create a workspace\./)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    settle()

    expect(openedPage).toBe(true)
    expect(openedTarget).toEqual({
      pane: 'git',
      repoId: null,
      sectionId: 'git-keep-local-main-up-to-date',
      hostScope: { kind: 'environment', environmentId: 'env-1' }
    })
    expect(writes).toEqual([{ refreshLocalBaseRefOnWorktreeCreate: true }])
  })
})
