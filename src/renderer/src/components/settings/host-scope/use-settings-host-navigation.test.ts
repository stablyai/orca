// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { ChatSettingsSection } from '../chat/ChatSettingsSection'
import { getChatSectionSearchEntries } from '../navigation/settings-navigation-interface-sections'
import type { SettingsNavigationTarget } from '../navigation/settings-navigation-types'
import { buildSettingsSearchResults } from '../navigation/settings-search-results'
import { useSettingsNavigationActions } from '../page/settings-view-model'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { useSettingsHostNavigation } from './use-settings-host-navigation'

const SERVER = { kind: 'environment' as const, environmentId: 'build-box' }
const settings = { ...getDefaultSettings('/home/me'), nativeChatPermissionMode: 'ask' as const }

function pairServer(wsl = false): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields Settings reads from a paired host.
  const environment = {
    id: SERVER.environmentId,
    name: 'Build box',
    createdAt: 1,
    pairingRevision: 1,
    runtimeId: null,
    endpoints: [],
    ...(wsl ? { orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } : {})
  } as unknown as PublicKnownRuntimeEnvironment
  useAppStore.setState({ settings, runtimeEnvironments: [environment] })
}

/** Every call stays unanswered, as an unreachable server's do; `then` never settles. */
const silentApi: object = new Proxy(() => silentApi, { get: () => silentApi })

const initialState = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

function shownRowIds(target: typeof SERVER | { kind: 'local' }): string[] {
  Reflect.set(window, 'api', silentApi)
  const { container, unmount } = render(
    createElement(
      TooltipProvider,
      null,
      createElement(
        ActiveSettingsSectionProvider,
        { value: 'chat' },
        createElement(ChatSettingsSection, {
          settings,
          updateSettings: () => {},
          writeSourceControlAiSettings: async () => {},
          searchEntries: [],
          showDesktopOnlySettings: true,
          hostScope: { target, available: true },
          isMounted: true
        })
      )
    )
  )
  const ids = new Set(getChatSectionSearchEntries().map((entry) => entry.targetSectionId))
  const shown = [...container.querySelectorAll('[id]')].map(({ id }) => id)
  unmount()
  return shown.filter((id) => ids.has(id))
}

const SERVER_ROWS = [
  'chat-launch-default',
  'chat-permissions',
  'chat-resume-on-restart',
  'chat-idle-stop',
  'chat-idle-compaction',
  'chat-background-compaction',
  'chat-claude-artifact-tool',
  'chat-prompt-suggestions',
  'chat-shell-environment'
]

it("shows only the picked server's rows, and no chat names on a WSL host", () => {
  pairServer()
  expect(shownRowIds(SERVER)).toEqual([...SERVER_ROWS, 'chat-names'])
  pairServer(true)
  expect(shownRowIds(SERVER)).toEqual(SERVER_ROWS)
  expect(shownRowIds({ kind: 'local' })).toContain('chat-text-size')
})

async function openSearchResult(targetId: string) {
  const setSettingsHostChoice = vi.fn()
  const pendingScrollTargetRef = { current: null }
  const model = {
    activeSectionId: 'chat',
    settingsProjectList: [],
    settingsHostScope: { target: SERVER, available: true },
    runtimeEnvironments: useAppStore.getState().runtimeEnvironments,
    setSettingsHostChoice,
    setProjectSubPage: () => {},
    setMcpServerSubPage: () => {},
    setHighlightedSettingsTarget: () => {},
    setPendingNavRequestTick: () => {}
  }
  const interactions = {
    pendingScrollTargetRef,
    pendingNavSectionRef: { current: null },
    pendingFocusTargetRef: { current: null },
    pendingFocusWatchRef: { current: null }
  }
  const { result } = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: what opening a result of the open page uses.
    useSettingsNavigationActions(model as never, interactions as never)
  )
  const found = buildSettingsSearchResults(
    [
      {
        id: 'chat',
        title: 'Chat UI',
        description: '',
        icon: () => null,
        group: 'interface',
        searchEntries: getChatSectionSearchEntries()
      }
    ],
    () => undefined
  ).find((entry) => entry.targetId === targetId)
  await act(async () => result.current.openSettingsSearchResult(found!))
  return { picked: setSettingsHostChoice.mock.calls, landsOn: pendingScrollTargetRef.current }
}

it("picks this computer for a search result the server's page leaves out, and lands on it", async () => {
  pairServer()
  expect(await openSearchResult('chat-text-size')).toEqual({
    picked: [[{ kind: 'local' }]],
    landsOn: 'chat-text-size'
  })
  expect(await openSearchResult('chat-names')).toEqual({ picked: [], landsOn: 'chat-names' })
  pairServer(true)
  expect((await openSearchResult('chat-names')).picked).toEqual([[{ kind: 'local' }]])
})

it("picks this computer for a link to a row the default server's page leaves out", () => {
  pairServer()
  const hostFor = (target: SettingsNavigationTarget) =>
    renderHook(() => useSettingsHostNavigation(target, SERVER)).result.current.settingsHostChoice
  expect(hostFor({ pane: 'voice', repoId: null })).toEqual({ kind: 'local' })
  expect(hostFor({ pane: 'chat', repoId: null, sectionId: 'chat-mcp-apps' })).toEqual({
    kind: 'local'
  })
  expect(hostFor({ pane: 'chat', repoId: null, sectionId: 'chat-idle-stop' })).toBeNull()
})
