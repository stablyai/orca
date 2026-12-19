// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { useSettingsHostNavigation } from '@/components/settings/host-scope/use-settings-host-navigation'
import type { SettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import { assert, expect, it } from 'vitest'
import { buildCmdJSettingsResults } from '@/components/cmd-j/palette-results'
import { buildSettingsNavigationMetadata } from '@/components/settings/navigation/build-settings-navigation-metadata'
import { getSettingsTargetFromSectionId } from './worktree-jump-palette-settings-target'

it('overrides a remote or WSL account selection only for the local Kimi API result', () => {
  const results = buildCmdJSettingsResults(
    buildSettingsNavigationMetadata({
      isMac: false,
      isWindows: true,
      isWebClient: false,
      showKimiApi: true,
      repos: []
    })
  )
  const resolveTarget = (id: string) => {
    const result = results.find((entry) => entry.targetSectionId === id)
    return result && getSettingsTargetFromSectionId(result.sectionId, result.targetSectionId)
  }

  const kimi = resolveTarget('accounts-kimi-api')
  expect(kimi).toEqual({
    pane: 'accounts',
    repoId: null,
    sectionId: 'accounts-kimi-api',
    hostScope: { kind: 'local' },
    intent: 'native-accounts'
  })
  assert.isDefined(kimi)
  const { result, rerender, unmount } = renderHook<
    ReturnType<typeof useSettingsHostNavigation>,
    SettingsNavigationTarget | null
  >(useSettingsHostNavigation, { initialProps: null })
  const remote = { kind: 'environment', environmentId: 'remote' } as const
  act(() => result.current.setSettingsHostChoice(remote))
  expect(result.current.settingsHostChoice).toEqual(remote)
  rerender(kimi)
  expect(result.current.settingsHostChoice).toEqual({ kind: 'local' })
  expect(result.current.nativeAccounts).toBe(true)
  act(() => result.current.consumeSettingsNavigation(kimi))
  rerender(null)
  expect(result.current.settingsHostChoice).toEqual({ kind: 'local' })
  expect(result.current.nativeAccounts).toBe(true)
  unmount()

  expect(resolveTarget('accounts-deepseek')).toEqual({
    pane: 'accounts',
    repoId: null,
    sectionId: 'accounts-deepseek'
  })
})
