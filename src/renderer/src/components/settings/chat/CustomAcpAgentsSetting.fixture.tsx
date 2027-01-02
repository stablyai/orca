import type { AcpRegistryCatalogResult } from '#shared/acp/acp-registry-types'
import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '#shared/native-chat/input/native-chat-session-options'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { NativeChatComposerField } from '@/components/native-chat/composer/editor/NativeChatComposerField'
import { NativeChatMessageList } from '@/components/native-chat/NativeChatMessageList'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'
import { AcpRegistryAgentDialog } from './AcpRegistryAgentDialog'
import { CustomAcpAgentsSetting } from './CustomAcpAgentsSetting'
import { CustomAcpAgentDialog } from './CustomAcpAgentDialog'
import { CustomCliAgentDialog } from './CustomCliAgentDialog'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

const SAMPLE_VIBE_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M3 4h4v4H3zm14 0h4v4h-4zM3 8h8v4H3zm10 0h8v4h-8zM3 12h18v4H3zm0 4h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4z"/></svg>'
)
const SAMPLE_AMP_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 3 21h4.5l1.8-4h5.4l1.8 4H21L12 2zm0 7.2L13.7 13h-3.4L12 9.2z"/></svg>'
)
const SAMPLE_PI_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M4 5h16v3h-3v11h-3V8h-4v11H7V8H4V5z"/></svg>'
)

const SAMPLE_CATALOG: AcpRegistryCatalogResult = {
  target: 'darwin-aarch64',
  agents: [
    {
      id: 'mistral-vibe',
      name: 'Mistral Vibe',
      version: '3.1.4',
      description: "Mistral's open-source CLI coding agent",
      icon: SAMPLE_VIBE_ICON,
      binary: {
        target: 'darwin-aarch64',
        archive: 'https://example.com/vibe-acp-darwin-aarch64.tar.gz',
        cmd: './vibe-acp',
        args: [],
        sha256: '4492735d66b615cb321e19e762199df957744ff9f8e7cccaf39fbebd55cad8a0'
      }
    },
    {
      id: 'amp-acp',
      name: 'Amp',
      version: '0.13.0',
      description: 'ACP wrapper for Amp — the frontier coding agent',
      icon: SAMPLE_AMP_ICON,
      binary: {
        target: 'darwin-aarch64',
        archive: 'https://example.com/amp-acp-darwin-aarch64.tar.gz',
        cmd: './amp-acp',
        args: [],
        sha256: 'ca3315e3e54ea85c7e5db09d19a1908cd2ea149c8e83a728cefb814c7a490edf'
      }
    },
    {
      id: 'pi-acp',
      name: 'pi ACP',
      version: '0.0.35',
      description: 'ACP adapter for the pi coding agent',
      icon: SAMPLE_PI_ICON,
      npx: { package: 'pi-acp@0.0.35', args: [] }
    },
    {
      id: 'fast-agent',
      name: 'fast-agent',
      version: '0.10.66',
      description: 'Python multi-agent workflow CLI with native ACP support',
      uvx: { package: 'fast-agent-acp==0.10.66', args: ['-x'] }
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      version: '2.4.2',
      description: 'The open source coding agent',
      builtInAgent: 'opencode'
    }
  ]
}

function CustomAcpPreview(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  return settings ? (
    <div className="settings-view-shell p-6">
      <ConfirmationDialogProvider>
        <CustomAcpAgentsSetting
          settings={settings}
          updateSettings={appStoreActions.updateSettings}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </ConfirmationDialogProvider>
    </div>
  ) : null
}

export const empty = defineFixture({
  width: 720,
  render: () => <CustomAcpPreview />
})

export const configured = defineFixture({
  width: 720,
  setup: () => {
    const state = useAppStore.getState()
    if (state.settings) {
      useAppStore.setState({
        settings: {
          ...state.settings,
          customAcpAgents: [
            {
              id: 'mistral-vibe-acp',
              name: 'Mistral Vibe',
              command:
                '/Users/demo/Library/Application Support/Orca/agent-runtimes/custom-acp/mistral-vibe/3.1.4/vibe-acp',
              args: [],
              iconUrl: SAMPLE_VIBE_ICON,
              iconMonochrome: true,
              registry: { id: 'mistral-vibe', version: '3.1.4', distribution: 'binary' }
            },
            {
              id: 'pi-acp',
              name: 'pi ACP',
              command: 'npx',
              args: ['-y', 'pi-acp@0.0.35'],
              iconUrl: SAMPLE_PI_ICON,
              iconMonochrome: true,
              registry: { id: 'pi-acp', version: '0.0.35', distribution: 'npx' }
            },
            {
              id: 'opencode-acp',
              name: 'OpenCode (BYO)',
              command: 'opencode',
              args: ['acp'],
              env: { LOG_LEVEL: 'info' }
            }
          ]
        }
      })
    }
  },
  render: () => <CustomAcpPreview />
})

export const registryCatalog = defineFixture({
  width: 960,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[
        {
          id: 'mistral-vibe-acp',
          name: 'Mistral Vibe',
          command: 'vibe-acp',
          args: [],
          iconUrl: SAMPLE_VIBE_ICON,
          iconMonochrome: true,
          registry: { id: 'mistral-vibe', version: '3.1.4', distribution: 'binary' }
        }
      ]}
      initialCatalog={SAMPLE_CATALOG}
      onSaveAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

export const registryInstall = defineFixture({
  width: 720,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[]}
      initialCatalog={SAMPLE_CATALOG}
      initialStep={{ kind: 'install', entry: SAMPLE_CATALOG.agents[1]! }}
      onSaveAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

export const addDialog = defineFixture({
  width: 720,
  render: () => (
    <CustomAcpAgentDialog
      open
      onOpenChange={() => {}}
      existingIds={['opencode-acp']}
      target={{ kind: 'local' }}
      onSave={() => {}}
    />
  )
})

export const customCliForm = defineFixture({
  width: 720,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[]}
      configuredCliAgents={[]}
      initialCatalog={SAMPLE_CATALOG}
      initialStep={{ kind: 'custom', mode: 'cli' }}
      onSaveAgent={async () => {}}
      onSaveCliAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

export const customCliHttpStatus = defineFixture({
  width: 720,
  render: () => (
    <CustomCliAgentDialog
      open
      onOpenChange={() => {}}
      initial={{
        id: 'loop-cli',
        name: 'Loop CLI',
        command: 'loop',
        args: ['--tui'],
        hookPreset: 'http-status'
      }}
      existingIds={['loop-cli']}
      target={{ kind: 'local' }}
      onSave={async () => {}}
    />
  )
})

export const customAcpForm = defineFixture({
  width: 720,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[]}
      configuredCliAgents={[]}
      initialCatalog={SAMPLE_CATALOG}
      initialStep={{ kind: 'custom', mode: 'acp' }}
      onSaveAgent={async () => {}}
      onSaveCliAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

const CONV_START = Date.parse('2026-12-28T18:10:00Z')
const CONVERSATION_MESSAGES: NativeChatMessage[] = [
  {
    id: 'm1',
    role: 'user',
    timestamp: CONV_START,
    source: 'transcript',
    blocks: [
      {
        type: 'text',
        text: 'Audit the retry backoff in `src/net/client.ts` and cap jitter so bursts stay bounded.'
      }
    ]
  },
  {
    id: 'm2',
    role: 'assistant',
    timestamp: CONV_START + 4_000,
    source: 'transcript',
    blocks: [
      { type: 'tool-call', name: 'Read', input: { file_path: 'src/net/client.ts' } },
      {
        type: 'tool-call',
        name: 'Edit',
        input: {
          file_path: 'src/net/client.ts',
          old_string: 'const delay = baseMs * 2 ** attempt + Math.random() * 1000',
          new_string:
            'const delay = Math.min(maxDelayMs, baseMs * 2 ** attempt * (0.8 + Math.random() * 0.4))'
        }
      },
      {
        type: 'text',
        text: 'Capped exponential backoff with ±20% bounded jitter in `src/net/client.ts`:\n\n- Clamped total wait to `maxDelayMs` (30s) so repeated failures cannot grow unbounded.\n- Replaced additive `Math.random() * 1000` jitter with proportional jitter around the current backoff window.\n- Ran the retry unit suite — all 14 checks pass.'
      }
    ] satisfies NativeChatBlock[]
  }
]

const CONVERSATION_OPTIONS: SessionOptionDescriptor[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    transport: 'agent-session',
    valueSource: 'reported',
    settable: true,
    kind: {
      type: 'select',
      currentValue: 'devstral-small-2507',
      choices: [
        { value: 'devstral-small-2507', label: 'Devstral Small' },
        { value: 'devstral-medium-2507', label: 'Devstral Medium' }
      ]
    }
  },
  {
    id: 'permissionMode',
    label: 'Permissions',
    category: 'mode',
    transport: 'agent-session',
    valueSource: 'applied',
    settable: true,
    kind: {
      type: 'select',
      currentValue: 'ask',
      settingsAgent: 'mistral-vibe-acp',
      choices: [
        { value: 'ask', label: 'Ask for approval' },
        { value: 'full-access', label: 'Full access' }
      ]
    }
  }
]

const noop = (): void => {}
const noopIme = {
  isComposing: () => false,
  ownsKeyDown: () => false,
  reset: noop,
  setComposing: noop
}

const CONVERSATION_SURFACE: SessionOptionsSurface = {
  subscribe: () => noop,
  getSnapshot: () => CONVERSATION_OPTIONS,
  setOption: async () => ({ status: 'applied', snapshot: CONVERSATION_OPTIONS }),
  invokeAction: async () => ({ status: 'applied', snapshot: CONVERSATION_OPTIONS })
}

function CustomAcpConversationPreview(): React.JSX.Element {
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  const session: NativeChatLiveSession = {
    agent: 'mistral-vibe-acp',
    sessionId: 'fixture-custom-acp-conv',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: CONVERSATION_MESSAGES
  }
  return (
    <div
      data-native-chat-root=""
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-[540px] flex-col overflow-hidden rounded-xl border border-border bg-chat-pane`}
      style={nativeChatAppearanceStyle({ theme })}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border/70 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <AgentIcon
            agent="mistral-vibe-acp"
            label="Mistral Vibe"
            icon={{ url: SAMPLE_VIBE_ICON, monochrome: true }}
            size={15}
          />
          <span className="truncate text-sm font-medium text-foreground">Mistral Vibe</span>
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
            ACP
          </span>
        </div>
        <span className="font-mono text-xs text-muted-foreground">devstral-small-2507</span>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
      </div>
      <div className="shrink-0 px-4 pb-3" data-native-chat-composer-scope="fixture:custom-acp">
        <NativeChatComposerField
          draftScopeKey="fixture:custom-acp"
          textareaRef={{ current: null }}
          draft=""
          disabled={false}
          hasPty
          canSend
          autocomplete={{ mode: 'none' }}
          mentionFiles={{ files: [], loading: false, failed: false }}
          activeSuggestion={0}
          notices={[]}
          imageAttachments={[]}
          sendButtonDisabled={false}
          isWorking={false}
          hasDraft={false}
          attachDisabled={false}
          dictationDisabled={false}
          isDictating={false}
          isDictationHoldMode={false}
          imeEnterGesture={noopIme}
          onDraftChange={noop}
          onTextareaSelect={noop}
          onKeyDown={noop}
          onImeSettled={noop}
          onPaste={noop}
          pickerListboxId="fixture-custom-acp-picker"
          onChoosePickerItem={noop}
          onRetrySkills={noop}
          onChooseMentionFile={noop}
          onRemoveImageAttachment={noop}
          onAttach={noop}
          onDictationToggle={noop}
          onDictationHoldStart={noop}
          onDictationHoldEnd={noop}
          onSend={noop}
          sessionOptionsSurface={CONVERSATION_SURFACE}
          sessionOptionsSnapshot={CONVERSATION_OPTIONS}
        />
      </div>
    </div>
  )
}

export const conversation = defineFixture({
  width: 760,
  setup: () => {
    const state = useAppStore.getState()
    if (state.settings) {
      useAppStore.setState({
        settings: {
          ...state.settings,
          customAcpAgents: [
            {
              id: 'mistral-vibe-acp',
              name: 'Mistral Vibe',
              command: 'vibe-acp',
              args: [],
              iconUrl: SAMPLE_VIBE_ICON,
              iconMonochrome: true,
              registry: { id: 'mistral-vibe', version: '3.1.4', distribution: 'binary' }
            }
          ]
        }
      })
    }
  },
  render: () => <CustomAcpConversationPreview />
})
