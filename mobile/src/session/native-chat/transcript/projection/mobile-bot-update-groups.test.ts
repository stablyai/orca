import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatTurnRow } from './use-mobile-native-chat-row-props'
import { mobileBotUpdateGroups } from './mobile-bot-update-groups'

const mail = (id: string): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: `Update ${id}` }],
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: `term_${id}`, terminalHandle: null, orcaSessionId: null },
        name: 'Quill',
        relation: 'worker'
      }
    ],
    orchestration: null
  }
})

const ITEM = { uid: 'item-1', number: 1, title: 'Fix login redirect' }

const NO_TURN_CHROME = (): MobileNativeChatTurnRow => ({
  turnStatus: null,
  turnDiff: undefined,
  hasReceipt: false,
  workRun: undefined,
  joinsWorkRun: false,
  foldedAway: false,
  turnKey: undefined,
  turnExpanded: false,
  activeTurnIsWorking: false,
  trailingRun: false,
  withoutMeta: false,
  mayStillGrow: false,
  reasoningIsLive: false,
  reasoningExpanded: false,
  onToggleReasoning: () => {},
  userMessageOpen: false,
  onToggleUserMessage: () => {}
})

describe('mobileBotUpdateGroups', () => {
  it('folds agent status notes and context/tidy-up notices into one unbroken update group', () => {
    const agentStatus: NativeChatMessage = {
      id: 'status-1',
      role: 'system',
      source: 'transcript',
      timestamp: 2,
      blocks: [],
      botItemNote: {
        noteId: 'w1',
        by: 'bot',
        entries: [{ ...ITEM, status: 'working', event: 'status', from: 'planned', to: 'working' }]
      }
    }
    const contextNotice: NativeChatMessage = {
      id: 'ctx-1',
      role: 'system',
      source: 'transcript',
      timestamp: 3,
      blocks: [
        {
          type: 'text',
          text: 'Updated soul applied',
          presentation: 'bot-context',
          botContext: { botId: 'b1', changed: ['soul'] }
        }
      ]
    }
    const tidyNotice: NativeChatMessage = {
      id: 'tidy-1',
      role: 'system',
      source: 'transcript',
      timestamp: 4,
      blocks: [
        {
          type: 'text',
          text: 'Tidied memory · 2 changes',
          presentation: 'bot-tidy-up',
          tidyUp: { botId: 'b1', changes: 2 }
        }
      ]
    }
    const askRow: NativeChatMessage = {
      id: 'ask-1',
      role: 'system',
      source: 'transcript',
      timestamp: 5,
      blocks: [],
      botItemNote: {
        noteId: 'w2',
        by: 'bot',
        entries: [
          {
            ...ITEM,
            status: 'working',
            event: 'commented',
            text: 'Ship it?',
            question: { id: 'q1', text: 'Ship it?' }
          },
          { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
        ]
      }
    }

    const rows = [
      mail('m1'),
      agentStatus,
      contextNotice,
      tidyNotice,
      mail('m2'),
      askRow,
      mail('m3')
    ]
    const groups = mobileBotUpdateGroups(rows, NO_TURN_CHROME, null, [], undefined, () => undefined)
    const group = groups.get('m1')
    expect(group?.updates.map((row) => row.id)).toEqual(['m1', 'status-1', 'ctx-1', 'tidy-1', 'm2'])
    expect(groups.get('ask-1')).toBeUndefined()
    expect(groups.get('m3')).toBeUndefined()
  })
})
