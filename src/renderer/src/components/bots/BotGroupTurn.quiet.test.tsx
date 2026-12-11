// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import type { BotGroup, BotGroupTurn as Turn } from '../../../../shared/bots/bot-group'
import { botItemsChangeScope } from '../../../../shared/bots/bot-change-scope'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../shared/bots/bot-items'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { useBotGroupFileContexts } from './BotGroupTranscriptOwner'

afterEach(cleanup)

function row(itemId: string, sequence: number, body: AgentJournalItemBody): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    body,
    sequence,
    observedAt: 1_000 + sequence,
    turnScope: { kind: 'turn', turnItemId: 'turn-1' }
  }
}

/** A member's turn in a group room: the mail that opened it, then the member's final words. */
function renderMemberTurn(state: 'running' | 'completed', words: string): HTMLElement {
  const turn: Turn = {
    operationId: 'mail-op',
    botId: 'bot-1',
    botName: 'Triage',
    avatar: null,
    agent: 'claude',
    sessionId: 'bot-group-member-1',
    mailbox: true,
    frozenItems: [
      row('turn-1', 0, {
        kind: 'turn',
        turnId: 'provider-turn',
        state,
        userItemId: 'mail',
        startedAt: 1_000,
        outcome: state === 'completed' ? 'success' : undefined,
        completedAt: state === 'completed' ? 3_000 : undefined
      }),
      row('mail', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Item ITEM-1 changed.' }]
      }),
      row('answer', 2, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: words }]
      })
    ]
  }
  return render(
    <TooltipProvider>
      <BotGroupTurn
        hostId="local"
        turn={turn}
        files={null}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
        roomRows={new BotGroupTranscriptRows()}
        tabId="room-tab"
        isVisible
        onStop={() => {}}
        onReply={() => {}}
        scrollMessageToTop={() => {}}
      />
    </TooltipProvider>
  ).container
}

it("draws a member's quiet result as its bot chat does, never its marker", () => {
  const note = renderMemberTurn('completed', 'Moved ITEM-1 to done.\n\nNO_REPLY')
  expect(note.textContent).toContain('Moved ITEM-1 to done.')
  expect(note.textContent).not.toContain('NO_REPLY')
  cleanup()
  expect(renderMemberTurn('running', 'NO_REPLY').textContent).not.toContain('NO_REPLY')
  cleanup()
  expect(renderMemberTurn('completed', 'NO_REPLY').textContent).not.toContain('NO_REPLY')
  cleanup()
  expect(renderMemberTurn('completed', 'Done, see ITEM-1.').textContent).toContain(
    'Done, see ITEM-1.'
  )
})

it('resolves a member-authored ask through failure and reassignment on its original host', async () => {
  const item = { uid: 'item-1', number: 1, title: 'Release gate' }
  const turn: Turn = {
    operationId: 'item-op',
    botId: 'bot-1',
    botName: 'Triage',
    avatar: null,
    agent: 'claude',
    sessionId: 'bot-group-member-2',
    mailbox: true,
    frozenItems: [
      row('turn-1', 0, {
        kind: 'turn',
        turnId: 'provider-turn',
        state: 'completed',
        userItemId: 'mail',
        startedAt: 1_000,
        outcome: 'success',
        completedAt: 3_000
      }),
      row('note-owner', 1, {
        kind: 'bot-item-note',
        noteId: 'm1',
        by: 'owner',
        entries: [
          { ...item, status: 'working', event: 'status', from: 'needs_you', to: 'working' },
          { ...item, status: 'working', event: 'commented', text: 'Secret teammate reply' }
        ]
      }),
      row('note-ask', 2, {
        kind: 'bot-item-note',
        noteId: 'w2',
        by: 'bot',
        entries: [
          {
            ...item,
            status: 'needs_you',
            event: 'commented',
            text: 'Proceed with rollout?',
            question: { id: 'e2', text: 'Proceed with rollout?' }
          },
          { ...item, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
        ]
      })
    ]
  }
  const member = makeTestBot({ id: turn.botId, folderWorkspaceId: 'member' })
  const newOwner = makeTestBot({ id: 'bot-2', folderWorkspaceId: 'backup' })
  const group: BotGroup = {
    id: 'room-app',
    name: 'Release crew',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'room',
    folderWorkspaceId: 'room-home',
    replyMode: { kind: 'mentions' },
    members: [
      { botId: member.id, sessionId: turn.sessionId },
      { botId: newOwner.id, sessionId: 'backup-chat' }
    ]
  }
  const ask: BotItemEvent = {
    id: 'e2',
    kind: 'commented',
    actor: { kind: 'bot', botId: member.id, chatId: turn.sessionId },
    data: { ask: { questions: [{ prompt: 'Proceed with rollout?', options: [] }] } },
    at: 2
  }
  let shown = makeTestBotItem(1, {
    ...item,
    owner: { botId: member.id, name: member.name },
    status: 'needs_you',
    waitingAsk: 'e2'
  })
  let events = [ask]
  let offline = false
  const before = useAppStore.getState().folderWorkspaces
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([member, newOwner])
  publishBotGroups([group])
  useAppStore.setState({
    folderWorkspaces: [group.folderWorkspaceId, member.folderWorkspaceId].map((id) =>
      makeFolderWorkspace({ id, folderPath: `/fixture/${id}` })
    )
  })
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      subscribe: async () => ({ unsubscribe: () => {} }),
      call: async ({
        method,
        params
      }: {
        method: string
        params?: { item?: string; botId?: string }
      }) => {
        if (method === 'bots.list') {
          return { ok: true, result: { bots: [member, newOwner] } }
        }
        if (method === 'bots.groups.list') {
          return { ok: true, result: { groups: [group] } }
        }
        if (
          method === 'bots.items.owner.show' &&
          !offline &&
          params?.item === item.uid &&
          (!params.botId || params.botId === shown.owner.botId)
        ) {
          return { ok: true, result: { item: shown, events } }
        }
        return { ok: false, error: { code: 'not_found', message: 'Fixture item unavailable' } }
      }
    }
  })
  function MemberTranscript() {
    const files = useBotGroupFileContexts([member], group, 'room-tab')
    return (
      <BotGroupTurn
        hostId="local"
        turn={turn}
        files={files.get(member.id) ?? null}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
        roomRows={new BotGroupTranscriptRows()}
        tabId="room-tab"
        isVisible
        onStop={() => {}}
        onReply={() => {}}
        scrollMessageToTop={() => {}}
      />
    )
  }
  try {
    const { container } = render(
      <TooltipProvider>
        <MemberTranscript />
      </TooltipProvider>
    )
    await screen.findByText('Needs you')
    expect(container.textContent).not.toContain('Secret teammate reply')
    expect(container.textContent).not.toContain('You moved')
    const notify = () =>
      emitBotsChangedWindowEvent(
        'local',
        botItemsChangeScope([
          { uid: item.uid, ownerBotId: member.id },
          { uid: item.uid, ownerBotId: newOwner.id }
        ]) ?? undefined
      )
    offline = true
    await act(async () => notify())
    expect(screen.queryByText('Needs you')).toBeNull()
    expect(screen.getByText('Proceed with rollout?')).toBeTruthy()
    offline = false
    shown = {
      ...shown,
      owner: { botId: newOwner.id, name: newOwner.name },
      status: 'working',
      waitingAsk: undefined
    }
    events = [
      ask,
      {
        id: 'e3',
        kind: 'commented',
        actor: { kind: 'owner' },
        data: { answers: 'e2', text: 'Proceed with rollout? → Yes' },
        at: 3
      }
    ]
    await act(async () => notify())
    await screen.findByText('Answered')
  } finally {
    cleanup()
    vi.unstubAllGlobals()
    publishBotGroups([])
    publishBots([])
    useAppStore.setState({ folderWorkspaces: before })
  }
})
