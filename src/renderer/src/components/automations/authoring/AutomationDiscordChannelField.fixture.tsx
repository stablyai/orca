import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import { AutomationBotTargetFields } from './AutomationBotTargetFields'

// Each server limits its channels, so the picker lists them from the record without asking the host.
const bot: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  discord: {
    applicationId: '1100',
    guilds: [
      {
        guildId: '2200',
        guildName: 'Acme',
        channels: [
          { id: '3301', name: 'reports' },
          { id: '3302', name: 'releases' }
        ]
      },
      { guildId: '2300', guildName: 'Side project', channels: [{ id: '3401', name: 'general' }] }
    ]
  },
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const picked: AutomationBotTarget = {
  botId: bot.id,
  runsIn: 'new',
  resultsTo: { discordChannel: '3301', ref: 'discord:2200:3301', label: 'Acme › #reports' }
}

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

const open = async (frame: HTMLElement, selector: string): Promise<void> => {
  const triggers = [...frame.querySelectorAll<HTMLButtonElement>(selector)]
  triggers
    .at(-1)
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const placeMenu = defineFixture({
  width: 340,
  render: () => <Form target={{ ...picked, resultsTo: 'chat' }} />,
  interact: (frame) => open(frame, 'button[role="combobox"]')
})
export const channelPicked = defineFixture({ width: 340, render: () => <Form target={picked} /> })
export const channelMenu = defineFixture({
  width: 340,
  render: () => <Form target={picked} />,
  interact: (frame) => open(frame, 'button[aria-label="Discord channel"]')
})
export const channelUnavailable = defineFixture({
  width: 340,
  render: () => (
    <Form
      target={{
        ...picked,
        resultsTo: { discordChannel: '9', ref: 'discord:9999:9', label: 'Old server › #ops' }
      }}
    />
  )
})
