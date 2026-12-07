import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot, BotAgent } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../shared/native-chat/input/native-chat-session-options'
import { BotGroupModelPicker, type BotGroupModelEntry } from './BotGroupModelPicker'

function makeBot(
  id: string,
  name: string,
  agent: BotAgent,
  mascot: BotMascotId,
  model?: string
): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent,
    avatar: mascotAvatar(mascot),
    paused: false,
    ...(model ? { launch: { model } } : {}),
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeSnapshot(currentModel: string): SessionOptionDescriptor[] {
  return [
    {
      id: 'model',
      category: 'model',
      label: 'Model',
      transport: 'agent-session',
      settable: true,
      valueSource: 'applied',
      kind: {
        type: 'select',
        currentValue: currentModel,
        choices: [
          { value: 'nvidia/nemotron-3-ultra-550b', label: 'Nemotron 3 Ultra 550B' },
          { value: 'kimi/kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
          { value: 'nvidia/nemotron-3.5-super-vl-120b', label: 'Nemotron 3.5 Super VL 120B' }
        ]
      }
    },
    {
      id: 'effort',
      category: 'thought_level',
      label: 'Reasoning',
      transport: 'agent-session',
      settable: true,
      valueSource: 'applied',
      kind: {
        type: 'select',
        currentValue: 'high',
        choices: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }
    }
  ]
}

const FIXTURE_BOTS: readonly Bot[] = [
  makeBot('adrian', 'Adrian', 'opencode', 'A1', 'nvidia/nemotron-3-ultra-550b'),
  makeBot('pepe', 'Pepe', 'opencode', 'B1'),
  makeBot('pablo', 'Pablo', 'opencode', 'D1')
]

const INITIAL_GROUP: BotGroup = {
  id: 'group-eng',
  name: 'Engineering',
  hostId: 'local',
  revision: 1,
  folder: 'group-eng',
  folderWorkspaceId: 'fw-group-eng',
  createdAt: 1,
  replyMode: { kind: 'all' },
  members: [
    { botId: 'adrian', sessionId: 'bot-group-member-adrian' },
    { botId: 'pepe', sessionId: 'bot-group-member-pepe', model: 'kimi/kimi-k3.1-pro' },
    { botId: 'pablo', sessionId: 'bot-group-member-pablo' }
  ]
}

const NOOP_SURFACE: SessionOptionsSurface = {
  getSnapshot: () => [],
  subscribe: () => () => {},
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] })
}

function GroupModelPickerPreview({ recipientId }: { recipientId: string | null }) {
  const [group, setGroup] = useState<BotGroup>(INITIAL_GROUP)
  const entries: BotGroupModelEntry[] = group.members.map((member) => {
    const bot = FIXTURE_BOTS.find((entry) => entry.id === member.botId)!
    const current = member.model ?? bot.launch?.model ?? 'nvidia/nemotron-3.5-super-vl-120b'
    return {
      bot,
      member,
      session: {
        optionSnapshot: makeSnapshot(current),
        optionSurface: NOOP_SURFACE,
        isWorking: false
      }
    }
  })

  return (
    <div className="native-chat-appearance flex min-h-[420px] w-full items-end justify-end bg-background p-6">
      <div className="flex w-full max-w-2xl items-center justify-between rounded-xl border border-border bg-card px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {recipientId ? 'Replies: Pepe' : 'Replies: All bots'}
        </span>
        <BotGroupModelPicker
          group={group}
          threadId={undefined}
          recipientId={recipientId}
          entries={entries}
          onGroupChange={setGroup}
          onSetModelOverride={async (botId, model) => {
            setGroup((current) => ({
              ...current,
              members: current.members.map((member) => {
                if (member.botId !== botId) {
                  return member
                }
                const { model: _prev, ...rest } = member
                return model !== null ? { ...rest, model } : rest
              })
            }))
          }}
          defaultOpen
        />
      </div>
    </div>
  )
}

export const multiBotOpen = defineFixture({
  width: 480,
  render: () => <GroupModelPickerPreview recipientId={null} />
})

export const singleBotTargeted = defineFixture({
  width: 480,
  render: () => <GroupModelPickerPreview recipientId="pepe" />
})
