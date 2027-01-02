import { useMemo, useState } from 'react'
import { Bot, Settings } from 'lucide-react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchPicker } from './AgentLaunchPicker'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { ChatUnavailableReason } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'

const LEVELS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]
// The host lists it apart from the levels, for chats only.
const ULTRACODE = [{ value: 'ultracode', label: 'Ultracode' }]

function models(
  rows: readonly (readonly [string, string])[],
  efforts: AgentSessionModelOption['efforts'] = [],
  extra: Partial<AgentSessionModelOption> = {}
): AgentSessionModelOption[] {
  return rows.map(([id, label], index) => ({
    id,
    label,
    isDefault: index === 0,
    efforts,
    ...(efforts.length ? { defaultEffort: 'high' } : {}),
    ...extra
  }))
}

function entry(
  agent: TuiAgent,
  label: string,
  listed: AgentSessionModelOption[],
  {
    surfaces = ['chat', 'terminal'],
    noChat
  }: { surfaces?: AgentPickerEntry['surfaces']; noChat?: ChatUnavailableReason } = {}
): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [
      surfaces.includes('chat')
        ? ({ kind: 'chat', agent } as const)
        : noChat
          ? ({ kind: 'cli', agent } as const)
          : ({ kind: 'terminal', agent } as const),
      ...(noChat ? [{ kind: 'chat-unavailable' as const, agent, reason: noChat }] : [])
    ],
    surfaces,
    defaultSurface: surfaces.includes('chat') ? 'chat' : 'terminal',
    terminal: {},
    structured: {},
    catalog: listed.length
      ? { origin: 'probe', fetchedAt: 1, listingNamesConfiguredModel: true, models: listed }
      : { origin: 'unknown' },
    catalogRead: 'settled'
  }
}

const CLAUDE = models(
  [
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-fable-5-2', 'Fable 5.2'],
    ['claude-sonnet-5-6', 'Sonnet 5.6'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-fable-5-1', 'Fable 5.1']
  ],
  LEVELS,
  { supportsFastMode: true, chatEfforts: ULTRACODE, ultracodeAtAnyLevel: true }
)
const CODEX = models(
  [
    ['gpt-6.1-sol', 'GPT-6.1-Sol'],
    ['gpt-6.1-terra', 'GPT-6.1-Terra'],
    ['gpt-6-astra', 'GPT-6-Astra'],
    ['gpt-6-luna', 'GPT-6-Luna']
  ],
  LEVELS.slice(0, 4),
  { serviceTiers: [{ value: 'fast', label: 'Fast' }] }
)
const SPEED_TIERS = [
  { value: 'fast', label: 'Fast', description: '2x speed, increased usage' },
  {
    value: 'ultrafast',
    label: 'Ultrafast',
    description: 'The fastest available responses for latency-sensitive work.'
  }
]
const OPENCODE = models([
  ['moonshot/kimi-k3', 'Kimi K3'],
  ['zai/glm-5.2', 'GLM 5.2'],
  ['alibaba/qwen-4-coder', 'Qwen 4 Coder'],
  ['deepseek/v4', 'DeepSeek V4'],
  ['minimax/m3', 'MiniMax M3']
])
const ANTIGRAVITY = models([
  ['gemini-3.5-pro', 'Gemini 3.5 Pro'],
  ['gemini-3.5-flash', 'Gemini 3.5 Flash'],
  ['gemini-3-pro', 'Gemini 3 Pro']
])

const everyday = (claude: Parameters<typeof entry>[3] = {}): AgentPickerEntry[] => [
  entry('claude', 'Claude', CLAUDE, claude),
  entry('claude-agent-teams', 'Claude agent teams', CLAUDE, { surfaces: ['terminal'] }),
  entry(
    'codex',
    'Codex',
    CODEX.map((model) => (model.isDefault ? { ...model, serviceTiers: SPEED_TIERS } : model)),
    { surfaces: ['chat'] }
  ),
  entry('antigravity', 'Antigravity', ANTIGRAVITY, { surfaces: ['terminal'] }),
  entry('grok', 'Grok', []),
  entry('opencode', 'OpenCode', OPENCODE),
  entry('amp', 'Amp', [], { surfaces: ['terminal'] })
]

const withUnavailable = (
  row: AgentPickerEntry,
  reason: 'notSignedIn' | 'cliMissing'
): AgentPickerEntry => ({ ...row, catalog: { origin: 'unknown', unavailable: { reason } } })

const PROVIDERS: AgentPickerEntry[] = [
  ...everyday().filter((row) => row.agent !== 'opencode'),
  withUnavailable(entry('copilot', 'GitHub Copilot', []), 'cliMissing'),
  entry(
    'opencode2',
    'OpenCode 2',
    models(
      [
        ['opencode/big-pickle', 'OpenCode API / Big Pickle'],
        [
          'amazon-bedrock/eu.mistral.pixtral-large-2502-v1:0',
          'Amazon Bedrock / Pixtral Large (25.02) (EU)'
        ],
        [
          'amazon-bedrock/us.mistral.pixtral-large-2502-v1:0',
          'Amazon Bedrock / Pixtral Large (25.02) (US)'
        ],
        ['a/kimi-k3', 'Moonshot / Kimi K3'],
        ['a/kimi-k3-0711', 'Moonshot / Kimi K3']
      ],
      LEVELS.slice(0, 3)
    )
  ),
  withUnavailable(entry('pi', 'Pi', []), 'notSignedIn')
]

const FIRST_RUN = everyday().map((row): AgentPickerEntry => ({
  ...row,
  catalog: { origin: 'unknown', listingInProgress: true },
  catalogRead: 'pending'
}))

const noop = (): void => {}

function Picker({
  claude,
  listed,
  agent = 'claude',
  surface
}: {
  claude?: Parameters<typeof entry>[3]
  listed?: AgentPickerEntry[]
  agent?: TuiAgent
  surface?: AgentPickerDraft['surface']
}): React.JSX.Element {
  const entries = useMemo(() => listed ?? everyday(claude), [listed, claude])
  const [pick, setPick] = useState<{
    agent: TuiAgent | null
    draft?: AgentPickerDraft
    bot?: string
  }>({ agent, draft: surface && { agent, surface, choices: {} } })
  const bots = ['Triage', 'Release notes', 'Support', 'Changelog', 'Standup'].map(
    (name, index): AgentPickerChoice => ({
      id: `bot:${name}`,
      label: name,
      icon: <Bot className="size-4" />,
      searchDetail: 'Bot',
      bot: { runsOn: index % 2 ? 'GPT-6.1-Sol' : 'Opus 5.6' },
      leading: index < 2,
      searchOnly: index >= 2 && pick.bot !== name,
      checked: pick.bot === name,
      onSelect: () => setPick({ agent: pick.agent, bot: name })
    })
  )
  return (
    <div className="flex min-h-[560px] items-start bg-background p-4 pl-80">
      <AgentLaunchPicker
        model={{
          state: 'settled',
          rows: entries.flatMap((row) => row.rows),
          detection: {
            detectedIds: entries.map((row) => row.agent),
            isLoading: false,
            isRefreshing: false,
            detectionFailed: false,
            needsServerUpdate: false,
            refresh: async () => []
          }
        }}
        chip
        entries={entries}
        agent={pick.agent}
        value={pick.draft}
        triggerLabel={pick.bot}
        emptyLabel="Blank Terminal"
        choices={[
          ...bots,
          { id: 'agent-settings', label: 'Agent settings…', icon: <Settings />, onSelect: noop }
        ]}
        onSelectBlankTerminal={() => setPick({ agent: null })}
        onPick={(picked, draft) => setPick({ agent: picked, draft })}
      />
    </div>
  )
}

const settle = (ms = 250): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function open(query?: string): Promise<void> {
  document
    .querySelector('[data-agent-launch-picker-trigger]')
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await settle(400)
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
  if (input && query) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }
}

export const home = defineFixture({ width: 960, render: () => <Picker />, interact: () => open() })
export const searchEffort = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: () => open('sonet max')
})
export const noMatch = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: () => open('zzzz')
})
export const terminalOnly = defineFixture({
  width: 960,
  render: () => <Picker agent="antigravity" />,
  interact: () => openOn('Gemini 3.5 Flash')
})
const OVER_SSH = { surfaces: ['terminal' as const], noChat: 'ssh' as const }
export const chatRefused = defineFixture({
  width: 960,
  render: () => <Picker claude={OVER_SSH} />,
  interact: () => openOn('Fable 5.2')
})
export const chatOnly = defineFixture({
  width: 960,
  render: () => <Picker agent="codex" />,
  interact: () => openOn('GPT-6.1-Terra')
})
export const noEffort = defineFixture({
  width: 960,
  render: () => <Picker agent="opencode" />,
  interact: () => open()
})
async function clickRow(label: string): Promise<void> {
  const row = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((item) =>
    item.textContent?.startsWith(label)
  )
  row?.click()
  await settle()
}
async function openOn(label: string): Promise<void> {
  await open()
  const row = [...document.querySelectorAll('[cmdk-item]')].find((item) =>
    item.textContent?.startsWith(label)
  )
  if (!row) {
    throw new Error(`Missing model picker row: ${label}`)
  }
  row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  await settle()
}
async function hoverRow(label: string, within?: string): Promise<void> {
  // Entering an icon mounts its tooltip around it, so the move that opens it finds it again.
  for (const [type, wait] of [
    ['pointerover', 50],
    ['pointermove', 900]
  ] as const) {
    const row = [...document.querySelectorAll('[cmdk-item]')].find((item) =>
      item.textContent?.startsWith(label)
    )
    const at = within ? row?.querySelector(within) : row
    at?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
    await settle(wait)
  }
}
export const hovered = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await open()
    await hoverRow('Sonnet 5.6')
  }
})
export const inTerminal = defineFixture({
  width: 960,
  render: () => <Picker surface="terminal" />,
  interact: () => openOn('Fable 5.2')
})
export const inChat = defineFixture({
  width: 960,
  render: () => <Picker surface="terminal" />,
  interact: async () => {
    await openOn('Fable 5.2')
    const chat = document.querySelector<HTMLButtonElement>(
      '[data-agent-model-setup] [data-surface="chat"]'
    )
    if (!chat || chat.disabled) {
      throw new Error('Chat is unavailable in the model picker fixture')
    }
    chat.click()
    await settle()
  }
})
export const agentName = defineFixture({
  width: 960,
  render: () => <Picker listed={PROVIDERS} />,
  interact: async () => {
    await open('pixtral')
    await hoverRow('Pixtral', '[role=img]')
  }
})
export const moreModels = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await open()
    document.querySelector<HTMLElement>('[data-jump="more:claude"]')?.click()
    await settle()
  }
})
export const picked = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await open()
    await clickRow('Sonnet 5.6')
  }
})
export const firstRun = defineFixture({
  width: 960,
  render: () => <Picker listed={FIRST_RUN} />,
  interact: async () => {
    await open()
    await settle(500)
  }
})

export const speedTiers = defineFixture({
  width: 960,
  render: () => <Picker agent="codex" />,
  interact: async () => {
    await open()
    document
      .querySelector('[data-agent-model-setup] button[aria-haspopup="menu"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await settle()
  }
})
export const ultracode = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await open()
    document.querySelector<HTMLElement>('[data-agent-model-setup] [role=switch]')?.click()
    await settle()
  }
})

async function jumpTo(label: string): Promise<void> {
  await open()
  const list = document.querySelector<HTMLElement>('[cmdk-list]')
  list?.scrollTo({ top: 60 })
  await settle()
  const button = document.querySelector<HTMLElement>(
    `[data-agent-model-rail] button[aria-label="${label}"]`
  )
  if (!button) {
    throw new Error(`Missing rail button: ${label}`)
  }
  button.click()
  await settle(900)
}
export const jumpedToAgent = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: () => jumpTo('Claude agent teams')
})
export const jumpedToGroup = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: () => jumpTo('Codex')
})
export const foldedAgent = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await open()
    document.querySelector<HTMLElement>('[cmdk-list]')?.scrollTo({ top: 10000 })
    await settle()
    await hoverRow('Claude agent teams')
  }
})
export const pickedInFoldedAgent = defineFixture({
  width: 960,
  render: () => <Picker />,
  interact: async () => {
    await jumpTo('Claude agent teams')
    document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"] ~ [cmdk-item]')?.click()
    await settle()
    await clickRow('Claude agent teams')
  }
})
