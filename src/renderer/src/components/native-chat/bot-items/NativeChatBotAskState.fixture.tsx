// Past asks in a bot chat, each labeled by where its item's events say it stands.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots, stubServerBots } from '../../../component-fixtures/fixture-bots'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { BotItemStatus, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const at = Date.parse('2026-11-14T15:14:00Z')
const environmentId = 'ask-fixture'
const pairedHostId = `runtime:${environmentId}` as const
const pairedBot = fixtureCos
const owner = {
  target: { kind: 'environment' as const, environmentId },
  sessionId: 'chat-cos',
  worktreeId: `folder:${fixtureCos.folderWorkspaceId}`
}

const askEvent = (id: string, prompts: string[]): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: pairedBot.id, chatId: 'chat-cos' },
  data: { ask: { questions: prompts.map((prompt) => ({ prompt, options: [] })) } },
  at
})
const answerEvent = (id: string, askId: string, text: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { answers: askId, text },
  at
})
/** Each item's status and newest events, as `bots.items.owner.show` answers them. */
const askReads: Record<string, { status: BotItemStatus; events: BotItemEvent[] }> = {
  'item-11': {
    status: 'working',
    events: [
      askEvent('e1', ['Use the sample file?']),
      answerEvent('e2', 'e1', 'Use the sample file? → Yes')
    ]
  },
  'item-12': {
    status: 'needs_you',
    events: [askEvent('e3', ['Release on Friday?']), askEvent('e4', ['Release on Monday instead?'])]
  },
  'item-13': {
    status: 'needs_you',
    events: [
      askEvent('e5', ['Which region first?', 'Notify customers?']),
      answerEvent('e6', 'e5', 'Which region first? → EU')
    ]
  },
  'item-14': { status: 'done', events: [] },
  // Sent anyway: the first line answered, the second skipped.
  'item-15': {
    status: 'working',
    events: [
      askEvent('e8', ['Which plan?', 'Which seat count?']),
      {
        ...answerEvent('e9', 'e8', 'Which plan? → Team'),
        data: {
          answers: 'e8',
          text: 'Which plan? → Team',
          decisions: [{ text: 'Team' }, null],
          skipped: [1]
        }
      }
    ]
  }
}

/** A paired Home shares its bot and folder IDs with a local Home. */
export const pastAsks = defineFixture({
  width: 680,
  store: {
    runtimeEnvironments: [
      {
        id: environmentId,
        name: 'Fixture server',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: environmentId
      }
    ],
    runtimeStatusByEnvironmentId: new Map([
      [
        environmentId,
        { status: createCompatibleRuntimeStatusResponse(environmentId).result, checkedAt: 1 }
      ]
    ]),
    folderWorkspaces: [
      makeFolderWorkspace({
        id: fixtureCos.folderWorkspaceId,
        projectGroupId: 'bots',
        name: fixtureCos.name,
        folderPath: '/home/fixture/.orca/bots/cos',
        executionHostId: pairedHostId
      })
    ],
    activeWorktreeId: owner.worktreeId,
    activeWorkspaceExecutionHostId: pairedHostId
  },
  setup: () => {
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: pairedHostId, state: 'live' }
      ],
      updateNeeded: []
    })
    stubBots([fixtureCos])
    publishBots([pairedBot], { threadReplies: false, webhooks: false }, pairedHostId)
    stubServerBots({ [environmentId]: [pairedBot] })
    const call = window.api.runtimeEnvironments.call
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...window.api.runtimeEnvironments,
      call: async (request: Parameters<typeof call>[0]) => {
        const params: unknown = request.params
        if (
          request.selector !== environmentId ||
          request.method !== 'bots.items.owner.show' ||
          !params ||
          typeof params !== 'object' ||
          !('botId' in params) ||
          params.botId !== pairedBot.id ||
          !('item' in params)
        ) {
          return call(request)
        }
        const uid = String(params.item)
        const read = askReads[uid]
        if (uid === 'item-16') {
          return new Promise<never>(() => {})
        }
        if (uid === 'item-17') {
          return { ok: false, error: { code: 'runtime_error', message: 'offline' } }
        }
        return read
          ? {
              ok: true,
              result: {
                item: {
                  uid,
                  status: read.status,
                  owner: { botId: pairedBot.id, name: pairedBot.name }
                },
                events: read.events
              }
            }
          : call(request)
      }
    })
  },
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <div className="bg-chat-pane p-4">
        <NativeChatBotNeedsYouCards
          items={[
            { uid: 'item-11', questionId: 'e1', question: 'Use the sample file?' },
            { uid: 'item-12', questionId: 'e3', question: 'Release on Friday?' },
            { uid: 'item-12', questionId: 'e4', question: 'Release on Monday instead?' },
            {
              uid: 'item-13',
              questionId: 'e5',
              question: 'Which region first?\nNotify customers?'
            },
            { uid: 'item-14', questionId: 'e7', question: 'Keep the old intro?' },
            { uid: 'item-15', questionId: 'e8', question: 'Which plan?' },
            { uid: 'item-16', questionId: 'e10', question: 'Still loading: add a changelog?' },
            { uid: 'item-17', questionId: 'e11', question: 'Read failed: rotate the sample key?' },
            { uid: 'item-18', question: 'Older note with no question ID: keep the banner?' }
          ]}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
})
