import { describe, expect, it } from 'vitest'
import type { AutomationRunMessage } from '../../../../../../src/shared/automations/automation-run-message'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { webhookRuleId } from '../../../../../../src/shared/connector-webhook-contract'
import { mobileNativeChatQuietTurns } from '../turn-state/mobile-native-chat-quiet-turns'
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
    const groups = mobileBotUpdateGroups(rows, NO_TURN_CHROME, null, [], undefined)
    const group = groups.get('m1')
    expect(group?.updates.map((row) => row.id)).toEqual(['m1', 'status-1', 'ctx-1', 'tidy-1', 'm2'])
    expect(groups.get('ask-1')).toBeUndefined()
    expect(groups.get('m3')).toBeUndefined()
  })

  it('folds recovered automation runs and tool-only quiet turns in bot chats while keeping start failures and non-bot turns out', () => {
    const waitRun = (runId: string): AutomationRunMessage => ({
      runId,
      automation: {
        id: 'wait-1',
        name: 'Wait for CI',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: '',
        once: {},
        workspaceId: null
      },
      trigger: 'event',
      wait: { kind: 'event', at: 1 },
      instructionsLength: 0
    })
    const notStarted = (id: string, runId: string): NativeChatMessage => ({
      id,
      role: 'system',
      source: 'transcript',
      timestamp: 2,
      blocks: [],
      automationRunNotStarted: {
        run: waitRun(runId),
        actsFor: [],
        error: 'Busy',
        text: 'Check CI.',
        at: 2
      }
    })
    const waitOver = (id: string, runId: string): NativeChatMessage => ({
      id,
      role: 'user',
      source: 'transcript',
      timestamp: 3,
      blocks: [{ type: 'text', text: 'Check CI.' }],
      automationRun: waitRun(runId)
    })
    const toolOnly: NativeChatMessage = {
      id: 't1',
      role: 'assistant',
      source: 'transcript',
      timestamp: 4,
      blocks: [
        {
          type: 'tool-call',
          name: 'Bash',
          input: { command: 'gh pr checks 1' },
          callId: 't1',
          state: 'completed'
        }
      ]
    }
    const completed = {
      'w-rec': { startedAt: 0, thinking: false, workedSeconds: 4, verdict: 'success' as const }
    }
    const raw = [mail('m1'), notStarted('fail-1', 'r-rec'), waitOver('w-rec', 'r-rec'), toolOnly]
    const turnKeys = ['m1', undefined, 'w-rec', 'w-rec']

    // Non-bot chat keeps the tool-only turn non-quiet.
    expect(mobileNativeChatQuietTurns(raw, turnKeys, completed, new Map(), false).turns.size).toBe(
      0
    )

    // Failed tool call and brand-new kickoff turn stay non-quiet even in bot chat.
    const failedTool: NativeChatMessage = {
      ...toolOnly,
      id: 't-err',
      blocks: [
        {
          type: 'tool-call',
          name: 'Bash',
          input: { command: 'exit 1' },
          callId: 't-err',
          state: 'failed'
        }
      ]
    }
    expect(
      mobileNativeChatQuietTurns(
        [waitOver('w-rec', 'r-rec'), failedTool],
        ['w-rec', 'w-rec'],
        completed,
        new Map(),
        true
      ).turns.size
    ).toBe(0)
    const kickoff: NativeChatMessage = {
      id: 'intro',
      role: 'user',
      source: 'transcript',
      timestamp: 1,
      blocks: [{ type: 'text', text: '' }],
      orcaNotice: 'bot-created'
    }
    expect(
      mobileNativeChatQuietTurns(
        [kickoff, toolOnly],
        ['intro', 'intro'],
        { intro: completed['w-rec'] },
        new Map(),
        true
      ).turns.size
    ).toBe(0)

    // Bot chat treats tool-only success as quiet, merges the earlier start failure, and folds the recovered run.
    const quiet = mobileNativeChatQuietTurns(raw, turnKeys, completed, new Map(), true)
    expect([...quiet.turns]).toEqual(['w-rec'])
    const listed = quiet.shown.filter((row) => !quiet.ids.has(row.id))
    expect(listed.map((row) => row.id)).toEqual(['m1', 'w-rec'])

    const withUnrecovered = [...listed, notStarted('fail-only', 'r-bad'), mail('m2')]
    const groups = mobileBotUpdateGroups(withUnrecovered, NO_TURN_CHROME, null, [], undefined)
    // Two sources with one update each stay two rows.
    expect(groups.get('m1')).toBeUndefined()
    expect(groups.get('w-rec')).toBeUndefined()
    expect(groups.get('fail-only')).toBeUndefined()
    expect(groups.get('m2')).toBeUndefined()
  })

  it("keeps an automation's runs in one group between messages, with the runs that didn't finish", () => {
    const result = (id: string, outcome: 'finished' | 'couldNotFinish'): NativeChatMessage => ({
      id,
      role: 'system',
      source: 'transcript',
      timestamp: 1,
      blocks: [
        {
          type: 'text',
          text: 'Hourly check finished',
          presentation: 'automation-result',
          automationResult: {
            automationId: 'hourly',
            automationName: 'Hourly check',
            botName: 'Plughino',
            runId: `run-${id}`,
            trigger: 'schedule',
            outcome,
            result: 'Swept the indexer.',
            at: 1
          }
        }
      ]
    })
    const rows = [
      result('r1', 'finished'),
      result('r2', 'couldNotFinish'),
      mail('m1'),
      result('r3', 'finished')
    ]
    const groups = mobileBotUpdateGroups(rows, NO_TURN_CHROME, null, [], undefined)
    expect(groups.get('r1')?.updates.map((row) => row.id)).toEqual(['r1', 'r2', 'r3'])
    expect(groups.get('r2')?.source).toBe('automation:hourly')
    expect(groups.get('m1')).toBeUndefined()
  })

  it('leaves a webhook setup card on its own row between folded updates', () => {
    const saved: NativeChatMessage = {
      id: 'hook',
      role: 'system',
      source: 'transcript',
      timestamp: 1,
      blocks: [],
      automationSaved: {
        change: 'created',
        automation: {
          id: 'hooked',
          name: 'Failed payment follow-up',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 0,
          dtstart: 0,
          rrule: '',
          on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }],
          workspaceId: null
        }
      }
    }
    // One sender: its updates fold together, so only the card can split them.
    const update = (id: string) => ({ ...mail(id), from: mail('m1').from })
    const rows = [update('m1'), update('m2'), saved, update('m3'), update('m4')]
    const groups = mobileBotUpdateGroups(rows, NO_TURN_CHROME, null, [], undefined)
    expect(groups.get('m1')?.updates.map((row) => row.id)).toEqual(['m1', 'm2'])
    expect(groups.get('hook')).toBeUndefined()
    expect(groups.get('m3')?.updates.map((row) => row.id)).toEqual(['m3', 'm4'])
  })
})
