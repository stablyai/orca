// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { ChatAgentLaunchSettings } from './ChatAgentLaunchSettings'
import { ChatPermissionSetting } from './ChatPermissionSetting'

const { mockState, useAppStoreMock, chatProviderState } = vi.hoisted(() => {
  const mockState = {
    settingsSearchQuery: '',
    openSettingsTarget: () => {},
    ensureNativeDetectedAgents: async () => []
  }
  const useAppStoreMock = Object.assign(
    (selector?: (state: typeof mockState) => unknown) =>
      selector ? selector(mockState) : mockState,
    { getState: () => mockState }
  )
  const agents: string[] = []
  return {
    mockState,
    useAppStoreMock,
    chatProviderState: { agents }
  }
})

vi.mock('@/store/index', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store', () => ({ useAppStore: useAppStoreMock }))
// The Custom ACP agent's icon reads `settings` by key; none here, so it shows its default.
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)
}))
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (selector: (state: typeof mockState) => unknown) => selector(mockState)
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStoreWithHostStatuses: () => ''
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useChatProgramFacts: () => {}
}))
vi.mock('./use-chat-permission-settings', () => ({
  useChatPermissionSettings: () => ({ capability: 'supported', settings: null })
}))

vi.mock('@/runtime/native-chat/agent-catalogs/chat-provider-agents', () => ({
  chatProviderAgents: () => chatProviderState.agents,
  managedRuntimeChatAgents: () => new Set<string>(),
  useHostStructuredAgentsVersion: () => 0
}))

const allCatalogAgents = getAgentCatalog().map((agent) => agent.id)
chatProviderState.agents = allCatalogAgents

afterEach(() => {
  cleanup()
  chatProviderState.agents = allCatalogAgents
})

const settings: GlobalSettings = {
  ...getDefaultSettings('/tmp/fixture-home'),
  nativeChatPermissionMode: 'ask'
}

// Settings rows can wrap other rows (a searchable setting is one); only leaf rows are list rows.
function leafRows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-settings-row]')].filter(
    (row) => row.querySelector('[data-settings-row]') === null
  )
}

// The cap is measured at the sixth direct row of the scroller's rows block, so every agent row
// must be a direct child there; a wrapper around the rows would silently uncap the list.
function directScrollRows(scroller: Element | null): Element[] {
  const rowsBlock = scroller?.firstElementChild?.firstElementChild
  return rowsBlock
    ? [...rowsBlock.children].filter((row) => row.hasAttribute('data-settings-row'))
    : []
}

it('scrolls the per-agent permission rows under a fixed header row', () => {
  const { container } = render(
    <SettingsGroup title="Behavior">
      <ChatPermissionSetting settings={settings} updateSettings={() => {}} forceVisible />
    </SettingsGroup>
  )
  const scroller = container.querySelector('[data-settings-scroll-rows]')
  expect(scroller).not.toBeNull()
  const [header, ...agentRows] = leafRows(container)
  // The header row and its Settings → Agents link stay put; every agent row scrolls.
  expect(header.textContent).toContain('Permissions for new chats')
  expect(scroller?.contains(header)).toBe(false)
  expect(agentRows.length).toBeGreaterThan(5)
  expect(agentRows.every((row) => scroller?.contains(row))).toBe(true)
  expect(directScrollRows(scroller)).toHaveLength(agentRows.length)
})

it('scrolls the default launch mode rows inside their card past five rows', () => {
  const { container } = render(
    <TooltipProvider>
      <ChatAgentLaunchSettings settings={settings} updateSettings={() => {}} />
    </TooltipProvider>
  )
  const scroller = container.querySelector('[data-settings-scroll-rows]')
  expect(scroller).not.toBeNull()
  const rows = leafRows(container)
  expect(rows.length).toBeGreaterThan(5)
  expect(rows.every((row) => scroller?.contains(row))).toBe(true)
  expect(directScrollRows(scroller)).toHaveLength(rows.length)
})

it('renders five or fewer default launch mode rows without a scroller', () => {
  chatProviderState.agents = allCatalogAgents.slice(0, 5)
  const { container } = render(
    <TooltipProvider>
      <ChatAgentLaunchSettings settings={settings} updateSettings={() => {}} />
    </TooltipProvider>
  )
  expect(container.querySelector('[data-settings-scroll-rows]')).toBeNull()
  expect(leafRows(container)).toHaveLength(5)
})
