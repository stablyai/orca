// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { buildCmdJSettingsResults } from '@/components/cmd-j/palette-results'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { AgentRuntimeSetting } from '../agents/runtime/AgentRuntimeSetting'
import { getSettingsScrollTarget } from '../navigation/settings-navigation-foundations'
import type { SettingsNavigationTarget } from '../navigation/settings-navigation-types'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import { useSettingsHostNavigation } from './use-settings-host-navigation'

afterEach(async () => {
  cleanup()
  await setRendererUiLanguage('en')
})

const server = { kind: 'environment', environmentId: 'server' } as const

function cmdJResult(title: string, isWindows = false) {
  const result = buildCmdJSettingsResults(
    buildSettingsNavigationMetadata({
      isMac: !isWindows,
      isWindows,
      isWebClient: false,
      repos: []
    })
  ).find((entry) => entry.title === title)
  expect(result, title).toBeDefined()
  return result
}

/** The computer Settings shows when this Cmd-J result opens while a server is picked. */
function hostAfterOpening(title: string) {
  const result = cmdJResult(title)
  const target: SettingsNavigationTarget = {
    pane: 'agents',
    repoId: null,
    sectionId: result?.targetSectionId
  }
  const { result: hook } = renderHook(() => useSettingsHostNavigation(null))
  act(() => hook.current.setSettingsHostChoice(server))
  act(() => hook.current.consumeSettingsNavigation(target))
  return hook.current.settingsHostChoice
}

it('switches to this computer only for a Cmd-J row the picked computer does not show', () => {
  expect(hostAfterOpening('Keep computer awake')).toEqual({ kind: 'local' })
  expect(hostAfterOpening('Name tabs automatically')).toEqual({ kind: 'local' })
  expect(hostAfterOpening('Agent permissions')).toEqual(server)
  expect(hostAfterOpening('Agents')).toEqual(server)
})

it('finds the agent runtime row in German, where the Cmd-J title and the row label differ', async () => {
  await setRendererUiLanguage('de')
  const target = cmdJResult('Agenten-Laufzeitumgebung', true)?.targetSectionId ?? ''
  const { container } = render(
    <AgentRuntimeSetting
      settings={createGlobalSettingsFixture()}
      updateSettings={vi.fn()}
      refresh={vi.fn()}
      wslSupportedPlatform
    />
  )
  expect(getSettingsScrollTarget(target, container)?.textContent).toContain(
    'Agentenlaufzeitumgebung'
  )
})
