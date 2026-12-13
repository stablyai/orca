// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { INITIAL_SETUP_SCRIPT_PROBE_STATE } from '../../setup-guide/setup-guide-progress-readiness'
import { setSetupScriptProbeCache } from '../../setup-guide/setup-script-probe-cache'
import { renderSettingsPage } from './settings-page-renderer'
import type { SettingsRenderContext } from './settings-render-context'

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', async (load) => ({
  ...(await load<object>()),
  checkRuntimeHooks: vi.fn()
}))
vi.mock('@/hooks/skills/runtime/use-onboarding-skill-runtime', () => ({
  useOnboardingSkillRuntime: () => ({ enabled: false })
}))

afterEach(() => {
  cleanup()
  setSetupScriptProbeCache(INITIAL_SETUP_SCRIPT_PROBE_STATE)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('checks each repo once across drawer reopens and compact layout changes', async () => {
  const settings = getDefaultSettings('/home')
  useAppStore.setState({
    settings,
    repos: ['one', 'two'].map((id) => ({
      id,
      path: `/${id}`,
      displayName: id,
      kind: 'git',
      badgeColor: '#888',
      addedAt: 1
    })),
    refreshPreflightStatus: vi.fn(),
    checkLinearConnection: vi.fn(),
    checkJiraConnection: vi.fn(),
    setupGuideBrowserMilestoneMigrated: true
  })
  vi.mocked(checkRuntimeHooks).mockResolvedValue({
    status: 'ok',
    hasHooks: false,
    hooks: null,
    mayNeedUpdate: false
  })
  const navigation = (compact: boolean, navigationOpen: boolean) => {
    const context = {
      model: { settings, activeSectionId: 'general', settingsSearchQuery: '', isWebClient: true },
      interactions: {
        compact,
        navigationOpen,
        searchInputRef: { current: null },
        browseButtonRef: { current: null }
      },
      navigation: { searchCandidates: [], navSections: [], visibleNavSections: [] },
      view: { generalNavGroups: [], repoNavSections: [], projectTree: [] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the empty page renders only the header and navigation with these fields.
    const page = context as unknown as SettingsRenderContext
    return <TooltipProvider>{renderSettingsPage(page)}</TooltipProvider>
  }

  const { rerender } = render(navigation(true, true))
  await waitFor(() => expect(checkRuntimeHooks).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('dialog')).toBeTruthy()
  rerender(navigation(true, false))
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(navigation(true, true))
  expect(screen.getByRole('dialog')).toBeTruthy()
  rerender(navigation(false, false))
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(navigation(true, true))
  expect(vi.mocked(checkRuntimeHooks).mock.calls.map(([, id]) => id)).toEqual(['one', 'two'])
})
