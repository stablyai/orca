// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { buildCmdJSettingsResults } from '@/components/cmd-j/palette-results'
import type { SettingsNavigationTarget } from '../navigation/settings-navigation-types'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import { useSettingsHostNavigation } from './use-settings-host-navigation'

afterEach(cleanup)

const server = { kind: 'environment', environmentId: 'server' } as const

/** The computer Settings shows when this Cmd-J result opens while a server is picked. */
function hostAfterOpening(title: string) {
  const result = buildCmdJSettingsResults(
    buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
  ).find((entry) => entry.title === title)
  expect(result, title).toBeDefined()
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
