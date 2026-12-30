import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

const noopSwitch = async (): Promise<boolean> => true

function makeEntry(
  agent: AgentPickerEntry['agent'],
  label: string,
  models: { id: string; name: string }[],
  defaultModel: string
): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: { model: defaultModel },
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: models.map((model) => ({
        id: model.id,
        label: model.name,
        isDefault: model.id === defaultModel,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
          { value: 'xhigh', label: 'XHigh' }
        ]
      }))
    },
    catalogRead: 'settled'
  }
}

const sampleEntries: AgentPickerEntry[] = [
  makeEntry(
    'claude',
    'Claude',
    [
      { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
      { id: 'claude-opus-4-6', name: 'Opus 4.6' },
      { id: 'claude-haiku-4-5', name: 'Haiku 4.5' }
    ],
    'claude-sonnet-4-6'
  ),
  makeEntry(
    'codex',
    'Codex',
    [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
      { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol' },
      { id: 'gpt-6.1-terra', name: 'GPT-6.1-Terra' }
    ],
    'gpt-6.2-sol'
  ),
  makeEntry(
    'antigravity',
    'Antigravity',
    [{ id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon' }],
    'gemini-4-neon-medium'
  ),
  makeEntry(
    'opencode',
    'OpenCode',
    [{ id: 'opencode-default', name: 'Default' }],
    'opencode-default'
  ),
  makeEntry('cursor', 'Cursor', [{ id: 'cursor-default', name: 'Default' }], 'cursor-default')
]

const claudeSnapshot: SessionOptionDescriptor[] = [
  {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'claude-sonnet-4-6',
      choices: [
        { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6', shortLabel: 'Sonnet' },
        { value: 'claude-opus-4-6', label: 'Opus 4.6', shortLabel: 'Opus' },
        { value: 'claude-haiku-4-5', label: 'Haiku 4.5', shortLabel: 'Haiku' }
      ]
    }
  },
  {
    id: 'effort',
    category: 'thought_level',
    label: 'Effort',
    transport: 'agent-session',
    settable: true,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: 'low',
      choices: [
        { value: 'default', label: 'Default' },
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium', shortLabel: 'Med' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'XHigh' },
        { value: 'max', label: 'Max' }
      ]
    }
  }
]

const noopOption = async () => ({ ok: true as const, snapshot: claudeSnapshot })

const surface: SessionOptionsSurface = {
  getSnapshot: () => claudeSnapshot,
  subscribe: () => () => {},
  setOption: noopOption,
  invokeAction: noopOption
}

function SwitcherFrame({
  harnessSwitch,
  closed
}: {
  harnessSwitch: NativeChatHarnessSwitchControl
  closed?: boolean
}): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex min-h-[340px] flex-col justify-end bg-chat-pane p-4">
      <div className="flex items-center justify-end rounded-xl border border-chat-composer-border bg-chat-composer-surface px-2.5 py-2 shadow-xs">
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={claudeSnapshot}
          isWorking={Boolean(harnessSwitch.pendingSwitch)}
          harnessSwitch={harnessSwitch}
          defaultOpen={!closed}
        />
      </div>
    </div>
  )
}

export const open = defineFixture({
  width: 460,
  render: () => (
    <SwitcherFrame
      harnessSwitch={{
        activeAgent: 'claude',
        pendingSwitch: null,
        selectedAgent: 'claude',
        switching: false,
        entries: sampleEntries,
        switchTo: noopSwitch
      }}
    />
  )
})

export const pendingNextTurn = defineFixture({
  width: 460,
  render: () => (
    <SwitcherFrame
      harnessSwitch={{
        activeAgent: 'claude',
        pendingSwitch: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        pickedTargetSelection: {
          agent: 'codex',
          options: { model: 'gpt-6.2-sol', effort: 'high' }
        },
        selectedAgent: 'codex',
        switching: false,
        entries: sampleEntries,
        switchTo: noopSwitch
      }}
    />
  )
})

const cliStage: NativeChatHarnessSwitchControl = {
  activeAgent: 'claude',
  pendingSwitch: { agent: 'codex', model: 'gpt-6.2-sol', changedVia: 'cli' },
  pickedTargetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } },
  targetModelLabel: 'GPT-6.2-Sol',
  selectedAgent: 'codex',
  switching: false,
  entries: sampleEntries,
  switchTo: noopSwitch
}

/** A stage made from the command line: its model label and where it came from, with Cancel. */
export const pendingFromCli = defineFixture({
  width: 460,
  render: () => <SwitcherFrame harnessSwitch={cliStage} />
})

/** The same stage on the closed pill, with its tooltip. */
export const pendingFromCliPill = defineFixture({
  width: 460,
  interact: async () => {
    const trigger = document.querySelector('[aria-haspopup="dialog"]')
    for (const type of ['pointerenter', 'pointermove']) {
      trigger?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
    }
    await new Promise((resolve) => setTimeout(resolve, 900))
  },
  render: () => <SwitcherFrame harnessSwitch={cliStage} closed />
})
