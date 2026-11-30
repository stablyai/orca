import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'
import { BotGroupChat } from './BotGroupChat'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'

// Synthetic data only: invented bots, group and folder.
const FIXTURE_TIME = Date.now()
const release: Bot = {
  ...fixtureCos,
  id: 'bot-release-sample',
  name: 'Release',
  folder: 'sample-release',
  folderWorkspaceId: 'fw-release-sample',
  chatSessionId: 'chat-release-sample'
}
const docs: Bot = {
  ...fixtureCos,
  id: 'bot-docs-sample',
  name: 'Docs',
  folder: 'sample-docs',
  folderWorkspaceId: 'fw-docs-sample',
  chatSessionId: 'chat-docs-sample'
}
const group: BotGroup = {
  id: 'group-sample',
  name: 'Sample crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'sample-crew',
  folderWorkspaceId: 'fw-sample-crew',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: release.id, sessionId: `room-${release.id}` },
    { botId: docs.id, sessionId: `room-${docs.id}` }
  ]
}

function turn(bot: Bot, at: number, answer: string): BotGroupMessage['turns'][number] {
  const operationId = `op-${bot.id}-${at}`
  const turnScope = { kind: 'turn', turnItemId: operationId } as const
  const completedAt = at + 2_000
  return {
    operationId,
    botId: bot.id,
    botName: bot.name,
    avatar: null,
    agent: bot.agent,
    sessionId: `room-${bot.id}`,
    frozenItems: [
      {
        itemId: operationId,
        revision: 1,
        sequence: 1,
        observedAt: at,
        turnScope,
        body: {
          kind: 'turn',
          turnId: operationId,
          state: 'completed',
          startedAt: at,
          completedAt,
          outcome: 'success'
        }
      },
      {
        itemId: `${operationId}-answer`,
        revision: 1,
        sequence: 2,
        observedAt: completedAt,
        turnScope,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: answer }] }
      }
    ]
  }
}
function message(sequence: number, text: string, bot: Bot, answer: string): BotGroupMessage {
  const createdAt = FIXTURE_TIME - (3 - sequence) * 60_000
  return {
    id: `m-${sequence}`,
    groupId: group.id,
    sequence,
    author: { kind: 'owner' },
    text,
    createdAt,
    turns: [turn(bot, createdAt, answer)]
  }
}
const messages = [
  message(
    1,
    'Draft the sample release notes?',
    release,
    'Drafted the notes in docs/notes.md. Three sections: fixes, changes and known issues. The known issues list is short this time.'
  ),
  message(
    2,
    '@Docs please check the wording in the changes section, and keep it short for the release page.',
    docs,
    'Tightened the changes section to five lines and kept the headings as they were.'
  )
]

function stubRoom(read: 'pending' | 'failed' | 'loaded'): void {
  stubBots([release, docs], undefined, {
    results: {
      'bots.groups.list': { groups: [group] },
      ...(read === 'loaded' ? { 'bots.groups.read': { group, messages, hasEarlier: false } } : {})
    }
  })
  if (read === 'loaded') {
    return
  }
  const runtime = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof runtime.call>[0]) => {
      if (request.method !== 'bots.groups.read') {
        return runtime.call(request)
      }
      return read === 'pending'
        ? new Promise(() => {})
        : { ok: false, error: { code: 'runtime_error', message: 'The group could not be read.' } }
    }
  })
}

// The bars show only after 150 ms, the status after 400 ms; wait past both before the shot.
const pastDelay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 700))

function Room(): React.JSX.Element {
  return (
    <div className="flex h-[680px] flex-col bg-background text-foreground">
      <BotGroupChat roomId={group.id} tabId="tab-group-sample" isVisible isFocusedGroup />
    </div>
  )
}

function room(width: number, read: 'pending' | 'failed' | 'loaded') {
  return defineFixture({
    width,
    setup: () => stubRoom(read),
    interact: pastDelay,
    render: () => <Room />
  })
}

// Why: 480 px is a split room pane at the window's minimum; 900 px a room tab on a wide window.
export const coldNarrow = room(480, 'pending')
export const coldWide = room(900, 'pending')
export const loadedNarrow = room(480, 'loaded')
export const loadedWide = room(900, 'loaded')
export const readFailed = room(900, 'failed')
