import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatRow } from '../../../../../shared/bots/bot-chat-row'
import { AutomationBotTargetFields } from './AutomationBotTargetFields'

const bot: Bot = {
  id: 'bot-ops',
  name: 'Ops',
  hostId: 'local',
  folder: 'ops',
  folderWorkspaceId: 'fw-ops',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-home',
  createdAt: 1,
  updatedAt: 1
}
const now = Date.now()
const chat = (
  id: string,
  title: string | null,
  minutesAgo: number,
  closed = false
): BotChatRow => ({
  id,
  title,
  lastActivityAt: now - minutesAgo * 60_000,
  lastAsked: null,
  lastSaid: null,
  home: false,
  self: false,
  closed,
  ...(closed ? { reason: 'ended' as const } : {})
})
const chats: BotChatRow[] = [
  { ...chat('chat-home', null, 2), home: true },
  chat('chat-release', 'Release notes draft', 12),
  chat('chat-metrics', 'Weekly metrics', 3 * 60),
  chat('chat-untitled', null, 26 * 60),
  chat('chat-flaky', 'Flaky test triage', 4 * 24 * 60, true)
]
// English whatever the machine's language, so shots compare.
const store = { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' as const } }
const base: AutomationBotTarget = { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }

function Form({ target }: { target: AutomationBotTarget }) {
  return (
    <aside className="w-[320px] border-l border-border/50 bg-muted/20 px-5 py-5">
      <AutomationBotTargetFields
        target={target}
        bot={bot}
        threadReplies
        hasEventThread={false}
        onChange={() => {}}
      />
    </aside>
  )
}

/** The bot's chats as its host lists them; null, the host refuses the read. */
const withChats = (rows: BotChatRow[] | null) => () =>
  stubBots([bot], undefined, {
    results: rows ? { 'bots.chats': { bot: bot.name, chats: rows } } : {}
  })

async function openRunsIn(frame: HTMLElement): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100))
  // Runs in is the form's first menu; its label is translated.
  frame
    .querySelector<HTMLButtonElement>('[role="combobox"]')
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const menuOpen = defineFixture({
  width: 340,
  store,
  setup: withChats(chats),
  render: () => <Form target={base} />,
  interact: openRunsIn
})
export const pickedChat = defineFixture({
  width: 340,
  store,
  setup: withChats(chats),
  render: () => (
    <Form
      target={{
        ...base,
        runsIn: 'chat',
        chat: { sessionId: 'chat-metrics', title: 'Weekly metrics' }
      }}
    />
  )
})
export const deletedChat = defineFixture({
  width: 340,
  store,
  setup: withChats(chats),
  render: () => (
    <Form
      target={{ ...base, runsIn: 'chat', chat: { sessionId: 'chat-gone', title: 'Old digest' } }}
    />
  ),
  interact: openRunsIn
})
export const closedChat = defineFixture({
  width: 340,
  store,
  setup: withChats(chats),
  render: () => (
    <Form
      target={{
        ...base,
        runsIn: 'chat',
        chat: { sessionId: 'chat-flaky', title: 'Flaky test triage' }
      }}
    />
  )
})
export const readFailed = defineFixture({
  width: 340,
  store,
  setup: withChats(null),
  render: () => <Form target={base} />,
  interact: openRunsIn
})
