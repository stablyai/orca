import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreatedWorktreeResult } from './worktree-create-payload'
import { showCreatedWorktreeBaseRefNotices } from './created-worktree-base-ref-notices'

const shown = vi.hoisted(() => ({ count: 0 }))
vi.mock(
  '@/components/sidebar/workspace-creation/base-ref-update/local-base-ref-suggestion-toast',
  () => ({
    showLocalBaseRefUpdateSuggestionToast: (suggestion: unknown) => {
      if (suggestion) {
        shown.count += 1
      }
    }
  })
)
vi.mock('./local-base-ref-refresh-toast', () => ({ showLocalBaseRefRefreshToast: () => {} }))
vi.mock(
  '@/components/sidebar/workspace-creation/base-ref-update/worktree-base-fallback-notice',
  () => ({ requestWorktreeBaseFallbackNotice: () => {} })
)
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: async () => {} }))

function makeState(overrides: { onboardingSettled: boolean; firstSkipped: boolean }) {
  const state = {
    updateSettings: async () => {},
    settings: null,
    openSettingsPage: () => {},
    openSettingsTarget: () => {},
    persistedUIReady: true,
    onboardingSettled: overrides.onboardingSettled,
    localBaseRefSuggestionFirstSkipped: overrides.firstSkipped,
    markLocalBaseRefSuggestionFirstSkipped: () => {
      state.localBaseRefSuggestionFirstSkipped = true
    }
  }
  return state
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this module reads only these fields.
const RESULT = {
  worktree: { id: 'wt' },
  localBaseRefUpdateSuggestion: { baseRef: 'origin/main', localBranch: 'main' }
} as unknown as CreatedWorktreeResult

function create(state: ReturnType<typeof makeState>): void {
  showCreatedWorktreeBaseRefNotices(RESULT, { kind: 'local' }, 'local', () => state)
}

describe('showCreatedWorktreeBaseRefNotices suggestion gate', () => {
  beforeEach(() => {
    shown.count = 0
  })

  it('stays quiet before onboarding settles without spending the first skip', () => {
    const state = makeState({ onboardingSettled: false, firstSkipped: false })
    create(state)
    expect(shown.count).toBe(0)
    expect(state.localBaseRefSuggestionFirstSkipped).toBe(false)
  })

  it('skips the first settled occurrence for new profiles, then shows', () => {
    const state = makeState({ onboardingSettled: true, firstSkipped: false })
    create(state)
    expect(shown.count).toBe(0)
    create(state)
    expect(shown.count).toBe(1)
  })

  it('shows right away for profiles saved before the rule', () => {
    create(makeState({ onboardingSettled: true, firstSkipped: true }))
    expect(shown.count).toBe(1)
  })
})
