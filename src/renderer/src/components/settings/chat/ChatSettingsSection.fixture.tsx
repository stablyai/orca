import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ChatSettingsSection } from './ChatSettingsSection'
import { getChatPermissionSearchEntry } from './chat-permission-search'
import type { SettingsSearchEntry } from '../search/settings-search'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import {
  forgetHostStructuredAgents,
  loadHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AGENT_SESSION_AGENTS_METHOD } from '../../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/installation/managed-runtime-install'
import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import { appStoreActions } from '@/store/actions'

const FIXTURE_CAPABILITIES = [
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY,
  AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY
] as const

const NO_SEARCH_ENTRIES: SettingsSearchEntry[] = []

let baseRuntime: typeof window.api.runtime | null = null

function ChatSettingsPreview({
  searchEntries = NO_SEARCH_ENTRIES
}: {
  searchEntries?: SettingsSearchEntry[]
}): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  return settings ? (
    <ActiveSettingsSectionProvider value="chat">
      <ChatSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        writeSourceControlAiSettings={async () => {}}
        searchEntries={searchEntries}
        showDesktopOnlySettings
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        isMounted
      />
    </ActiveSettingsSectionProvider>
  ) : null
}

export const desktop = defineFixture({ width: 820, render: () => <ChatSettingsPreview /> })
export const narrow = defineFixture({ width: 390, render: () => <ChatSettingsPreview /> })

// The real page density: Settings shell rows are 44px minimum, which sets the five-row caps.
function InSettingsShell({
  searchEntries
}: {
  searchEntries?: SettingsSearchEntry[]
}): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background text-foreground">
      <div className="p-6">
        <ChatSettingsPreview searchEntries={searchEntries} />
      </div>
    </div>
  )
}

function readAgentParam(params: unknown): string {
  if (
    typeof params === 'object' &&
    params !== null &&
    'agent' in params &&
    typeof params.agent === 'string'
  ) {
    return params.agent
  }
  return ''
}

function seedChatAgents(count: number | null, pendingInstallIndex: number | null): void {
  baseRuntime ??= window.api.runtime
  const runtime = baseRuntime
  const catalog = count === null ? getAgentCatalog() : getAgentCatalog().slice(0, count)
  const agents = catalog.map((agent, index) => ({
    agent: agent.id,
    capabilities: {},
    ...(index === pendingInstallIndex ? { managedRuntime: true } : {})
  }))
  forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID])
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    getStatus: async () => ({
      ...(await runtime.getStatus()),
      capabilities: [...FIXTURE_CAPABILITIES]
    }),
    call: (request: Parameters<typeof runtime.call>[0]) =>
      request.method === AGENT_SESSION_AGENTS_METHOD
        ? Promise.resolve({ id: 'fixture', ok: true, result: { agents }, _meta: {} })
        : runtime.call(request),
    subscribe: (
      request: Parameters<typeof runtime.subscribe>[0],
      callback: Parameters<typeof runtime.subscribe>[1]
    ) => {
      if (request.method === 'managedRuntime.subscribe') {
        const agent = readAgentParam(request.params)
        queueMicrotask(() => {
          callback({
            id: 'fixture',
            ok: true,
            result: {
              agent,
              revision: 1,
              available: true,
              version: '1.0.0',
              installedVersion: null,
              installedCurrent: false,
              source: null,
              operation: null
            },
            _meta: { runtimeId: 'fixture' }
          })
        })
        return Promise.resolve({ unsubscribe: () => {}, sendBinary: () => {} })
      }
      return runtime.subscribe(request, callback)
    }
  })
  // Why: the web preload's getStatus has no paired runtime to ask and rejects, which leaves the
  // capabilities unknown and holds the pending agent's install line back; seed them directly.
  setLocalRuntimeCapabilitiesForTests(FIXTURE_CAPABILITIES)
  void loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, FIXTURE_CAPABILITIES, null)
  useAppStore.setState((state) =>
    state.settings
      ? {
          settings: {
            ...state.settings,
            nativeChatPermissionMode: 'ask',
            agentPermissionDefault: 'own'
          }
        }
      : {}
  )
}

async function waitForLayout(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50))
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

async function scrollListsToBottom(frame: HTMLElement): Promise<void> {
  await waitForLayout()
  for (const scroller of frame.querySelectorAll<HTMLElement>('[data-settings-scroll-rows] > div')) {
    scroller.scrollTop = scroller.scrollHeight
  }
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

export const shellFiveAgents = defineFixture({
  width: 820,
  setup: () => seedChatAgents(5, null),
  render: () => <InSettingsShell />,
  interact: waitForLayout
})
export const shellManyAgents = defineFixture({
  width: 820,
  setup: () => seedChatAgents(null, 2),
  render: () => <InSettingsShell />,
  interact: waitForLayout
})
export const shellManyAgentsNarrow = defineFixture({
  width: 390,
  setup: () => seedChatAgents(null, 2),
  render: () => <InSettingsShell />,
  interact: waitForLayout
})
export const shellManyAgentsScrolled = defineFixture({
  width: 820,
  setup: () => seedChatAgents(null, 2),
  render: () => <InSettingsShell />,
  interact: scrollListsToBottom
})

// Search leaves only the Permissions setting in its card, so its list meets the card's bottom corner.
export const shellManyAgentsSearchPermissions = defineFixture({
  width: 820,
  store: { settingsSearchQuery: 'Permissions for new chats' },
  setup: () => seedChatAgents(null, 2),
  render: () => <InSettingsShell searchEntries={[getChatPermissionSearchEntry(true)]} />,
  interact: scrollListsToBottom
})

// Keyboard focus on a control below the cap: focus() scrolls it into view, and the ring must
// stay clear of the scroller edge.
async function focusLastScrolledControl(frame: HTMLElement): Promise<void> {
  await waitForLayout()
  const scroller = frame.querySelector<HTMLElement>('[data-settings-scroll-rows] > div')
  const controls = scroller?.querySelectorAll<HTMLElement>('button, [role="combobox"], input')
  const last = controls ? [...controls].at(-1) : undefined
  // Why: focusVisible draws the keyboard ring for a scripted focus, as a real Tab would.
  const keyboardFocus: FocusOptions & { focusVisible?: boolean } = { focusVisible: true }
  last?.focus(keyboardFocus)
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

export const shellManyAgentsKeyboardFocus = defineFixture({
  width: 820,
  setup: () => seedChatAgents(null, 2),
  render: () => <InSettingsShell />,
  interact: focusLastScrolledControl
})
