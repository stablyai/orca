// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { getChatBehaviorEntriesByKey } from '../chat/chat-behavior-search'
import { needsThisComputer, showsPickedHostRow } from './picked-host-rows'
import { useSettingsHostNavigation } from './use-settings-host-navigation'

const HOST = { kind: 'environment', environmentId: 'build-box' }
const LINK = { pane: 'chat' as const, repoId: null }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the host choice reads.
const WSL_HOST = {
  id: 'build-box',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
} as unknown as PublicKnownRuntimeEnvironment

type Args = Parameters<typeof useSettingsHostNavigation>[0]
const render = (initialProps: Args) => renderHook(useSettingsHostNavigation, { initialProps })

afterEach(cleanup)

it('holds a chat names link until the list says the default host is WSL, then edits this computer', () => {
  const args: Args = {
    link: { ...LINK, sectionId: 'chat-names' },
    defaultEnvironmentId: 'build-box',
    environments: [],
    catalogHydrated: false,
    isWebClient: false
  }
  const { result, rerender } = render(args)
  expect(result.current.settingsNavigationTarget).toBeNull()

  rerender({ ...args, environments: [WSL_HOST], catalogHydrated: true })
  const link = result.current.settingsNavigationTarget
  expect(link).toEqual(args.link)
  act(() => result.current.consumeSettingsNavigation(link!))
  rerender({ ...args, link: null, environments: [WSL_HOST], catalogHydrated: true })
  expect(result.current.settingsHostScope.target).toEqual({ kind: 'local' })
})

it('keeps every row and the serving host on the web page', () => {
  const { result } = render({
    link: { ...LINK, sectionId: 'chat-mcp-apps' },
    defaultEnvironmentId: 'build-box',
    environments: [WSL_HOST],
    catalogHydrated: true,
    isWebClient: true
  })
  expect(result.current.settingsHostScope).toEqual({ target: HOST, available: true })
})

it('sends the Suggested prompts result to this computer while the server keeps its own row', () => {
  const rowId = getChatBehaviorEntriesByKey().promptSuggestions.targetSectionId!
  expect(needsThisComputer('chat', rowId, 'server')).toBe(true)
  expect(needsThisComputer('chat', rowId, undefined)).toBe(false)
  expect(showsPickedHostRow(rowId, 'server')).toBe(true)
})
