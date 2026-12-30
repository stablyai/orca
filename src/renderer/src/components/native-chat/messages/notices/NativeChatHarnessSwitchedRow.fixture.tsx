import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
  type AgentSessionHarnessSwitchRow
} from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { BotChatSwitchScopeContext } from '../../../bots/chats/bot-chat-switch'
import { NativeChatUserBubble } from '../rows/NativeChatUserBubble'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function at(daysAgo: number, hours: number, minutes: number): number {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  date.setHours(hours, minutes, 0, 0)
  return date.getTime()
}

const OPUS = { agent: 'claude', model: 'claude-opus-5-5', label: 'Opus 5.5' } as const
const SONNET = { agent: 'claude', model: 'claude-sonnet-5-5', label: 'Sonnet 5.5' } as const
const ASTRA = { agent: 'codex', model: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' } as const
const SCOPE = { botName: 'Bot Builder', defaultAgent: 'claude' }
type Endpoint = typeof OPUS | typeof SONNET | typeof ASTRA

function switchRow(
  from: Endpoint,
  to: Endpoint,
  changedBy?: AgentSessionHarnessSwitchRow['changedBy']
): AgentSessionHarnessSwitchRow {
  return {
    fromAgent: from.agent,
    toAgent: to.agent,
    fromModel: from.model,
    toModel: to.model,
    fromModelLabel: from.label,
    toModelLabel: to.label,
    ...(changedBy ? { changedBy } : {})
  }
}

function Divider({ row }: { row: AgentSessionHarnessSwitchRow }): React.JSX.Element {
  const sameAgent = row.fromAgent === row.toAgent
  return (
    <NativeChatNoticeRow
      block={{
        type: 'text',
        text: 'Switched',
        presentation: sameAgent
          ? AGENT_SESSION_MODEL_SWITCHED_PRESENTATION
          : AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
        harnessSwitch: row
      }}
    />
  )
}

function Bubble({ children }: { children: string }): React.JSX.Element {
  return (
    <div className="flex flex-col items-end">
      <NativeChatUserBubble>{children}</NativeChatUserBubble>
    </div>
  )
}

function Transcript(): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane px-6 py-5 text-sm text-chat-foreground">
      <Bubble>Why did the release notes job skip the changelog step?</Bubble>
      <p>It read the changelog before the version bump. I moved the read after it.</p>
      <Divider row={switchRow(ASTRA, OPUS, { at: at(2, 14, 15), via: 'cli' })} />
      <Bubble>Skip the step when only docs changed.</Bubble>
      <Divider row={switchRow(OPUS, ASTRA, { at: at(0, 10, 40), via: 'cli' })} />
      <Bubble>Summarize the last three release runs.</Bubble>
      <Divider row={switchRow(ASTRA, OPUS, { at: at(0, 11, 8), via: 'settings' })} />
      <Bubble>Draft the release note for the docs-only skip.</Bubble>
      <Divider row={switchRow(OPUS, SONNET, { at: at(0, 13, 30), via: 'cli' })} />
      <Bubble>Tighten the wording.</Bubble>
      <Divider row={{ fromAgent: 'claude', toAgent: 'codex' }} />
      <Bubble>Review the whole change before we ship.</Bubble>
    </div>
  )
}

async function hoverLastDivider(): Promise<void> {
  const divider = [...document.querySelectorAll('[data-native-chat-harness-switched]')].at(-1)
  for (const type of ['pointerenter', 'pointermove']) {
    divider?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
  }
  await pause(900)
}

/** CLI, Settings and same-agent model dividers, then an older divider without an origin. */
export const transcript = defineFixture({ width: 760, render: () => <Transcript /> })

/** A 420px pane: endpoints stay whole, the time moves into the tooltip. */
export const narrow = defineFixture({
  width: 420,
  interact: hoverLastDivider,
  render: () => (
    <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane px-6 pt-16 pb-5 text-sm text-chat-foreground">
      <Divider row={switchRow(OPUS, SONNET, { at: at(0, 13, 30), via: 'cli' })} />
      <Divider row={switchRow(SONNET, ASTRA, { at: at(0, 14, 15), via: 'cli' })} />
    </div>
  )
})

/** The CLI divider's tooltip at full width. */
export const cliTooltip = defineFixture({
  width: 760,
  interact: hoverLastDivider,
  render: () => (
    <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane px-6 pt-16 pb-5 text-sm text-chat-foreground">
      <Divider row={switchRow(OPUS, ASTRA, { at: at(0, 14, 15), via: 'cli' })} />
    </div>
  )
})

/** A bot's side chat: a composer switch stays in this chat; a bot-wide CLI change does not say so. */
export const sideChat = defineFixture({
  width: 760,
  interact: hoverLastDivider,
  render: () => (
    <BotChatSwitchScopeContext.Provider value={SCOPE}>
      <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane px-6 pt-5 pb-5 text-sm text-chat-foreground">
        <Divider row={switchRow(OPUS, ASTRA, { at: at(0, 13, 5), via: 'cli' })} />
        <div className="h-14" />
        <Divider row={switchRow(ASTRA, OPUS, { at: at(0, 14, 15), via: 'composer' })} />
      </div>
    </BotChatSwitchScopeContext.Provider>
  )
})
