import { afterEach, describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ORCA_CLI_SHELL_LAUNCHER } from '../../shared/cli/orca-cli-display-command'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import type { ClaudeJournalSnapshot } from '../claude/subagents/claude-subagent-journaled-identities'
import { connectorPostAttempts } from './connector-post-attempts'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import {
  CLAUDE_SESSION,
  FOLDER_ID,
  NOW,
  OTHER_THREAD,
  THREAD,
  WORKTREE_ID,
  assistantTextFrame,
  bgBashFrame,
  createFollowupJournalDb,
  localOpenerBody,
  posted,
  resultFrame,
  slackOpenerBody,
  taskNotificationFrame,
  taskStartedFrame,
  taskUpdatedFrame
} from './claude-background-task-followup-journal.test-fixture'

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

let nextSessionCounter = 200

async function createRealHarness(options?: { botKind?: 'bot' | 'bot-chat' }) {
  nextSessionCounter += 1
  const sessionId = testOrcaSessionId(String(nextSessionCounter).padStart(8, '0'))
  const paneKey = chatPaneKey(sessionId)
  const journalDb = createFollowupJournalDb(sessionId)

  let currentRow: AgentStatusIpcPayload | null = null
  let nextWorkersReadHook: (() => void) | null = null
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()

  let link: ExternalConversationLink = {
    ...THREAD,
    sessionId,
    agent: 'claude',
    paneKey,
    bot: { kind: options?.botKind ?? 'bot', botId: 'agent-example' },
    place: '#example-channel',
    createdAt: NOW - 10_000
  }
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [link]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host exposes only the methods ExternalConversationSeam reads.
  const chat = {
    publishedWork: () => undefined,
    subscribeTurnCompletions: (sub: { emit: TurnCompletionEmit }) => {
      completionListeners.add(sub.emit)
      return () => completionListeners.delete(sub.emit)
    },
    observeJournalPublications: () => () => {},
    journalReads: async () => journalDb.reads
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: WORKTREE_ID, sessionId, agent: 'claude' }),
      workLinks: async () => []
    },
    workers: {
      read: async () => {
        const hook = nextWorkersReadHook
        nextWorkersReadHook = null
        hook?.()
        return new Map()
      }
    }
  }

  let translator: ReturnType<typeof createClaudeJournalTranslator>
  let seam: ExternalConversationSeam
  let release: () => void = () => {}
  let events: ConversationEvent[] = []

  async function bootTranslatorAndSeam() {
    await journalDb.flushWrites()
    translator?.dispose()
    release()
    seam?.dispose('connectors_disabled')
    events = []
    const snapshot: ClaudeJournalSnapshot = await journalDb.reads.claudeSnapshot()
    translator = createClaudeJournalTranslator({
      sink: {
        appendItem: (id, body, opts) => journalDb.writeItem(id, body, opts),
        appendTombstone: () => {},
        publish: () => {},
        journalSnapshot: () => snapshot
      }
    })
    seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => journalDb.orchDb),
      onWorkspaceRemoved: () => () => {},
      readHookRow: (key) => (key === paneKey ? currentRow : null),
      onAgentPaneChange: (listener) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      },
      actsForOf: () => 'owner',
      promptsAudience: () => true
    })
    release = seam.watch(host, (event) => {
      if (event.kind !== 'snapshot') {
        events.push(event)
      }
    })
  }

  await bootTranslatorAndSeam()
  cleanups.push(() => {
    translator?.dispose()
    release()
    seam?.dispose('connectors_disabled')
    journalDb.close()
  })

  function frame(
    observedAt: number,
    message: Record<string, unknown>,
    extra?: {
      startsTurn?: true
      clientMessageId?: string
      startedSend?: { clientMessageId: string; requestedAt: number }
    }
  ) {
    translator.handle({
      type: 'message',
      sessionId,
      observedAt,
      message: { session_id: CLAUDE_SESSION, parent_tool_use_id: null, ...message },
      ...extra
    })
  }

  const pushStatus = (state: 'working' | 'done', at: number) => {
    currentRow = {
      paneKey,
      state,
      prompt: '',
      connectionId: null,
      receivedAt: at,
      stateStartedAt: at,
      structuredHost: 'owned'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
    paneListeners.forEach((listener) => listener({ paneKey } as AgentPaneChange))
  }

  async function notifyWorking(at: number) {
    await journalDb.flushWrites()
    pushStatus('working', at)
  }

  async function finishTurn(turnId: string, at: number) {
    await journalDb.flushWrites()
    pushStatus('done', at)
    const journalCursor = journalDb.currentContextCursor()
    completionListeners.forEach((emit) =>
      emit({
        type: 'completion',
        completion: {
          sessionId,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: WORKTREE_ID,
            workspaceKind: 'folder'
          },
          turnId,
          outcome: 'success',
          completedAt: at,
          journalCursor
        }
      })
    )
    for (let i = 0; i < 6; i += 1) {
      await flushMicrotasks()
    }
  }

  async function readTurnRow(turnId: string): Promise<AgentJournalRenderItem | undefined> {
    await journalDb.flushWrites()
    const window = await journalDb.reads.operationWindow({
      turnIds: [turnId],
      itemIds: [turnId],
      anchorsOnly: true,
      withoutToolOutput: true
    })
    return window.snapshot.items.find((item) => readAgentJournalTurn(item.body)?.turnId === turnId)
  }

  async function startBg(
    tag: string,
    opts?: {
      body?: AgentJournalMessageItem
      tasks?: readonly { toolUseId: string; taskId: string; command?: string }[]
    }
  ) {
    const clientMessageId = `msg-${tag}`
    const userUuid = `u-${tag}`
    const body = opts?.body ?? slackOpenerBody(`del-${tag}`, `Run ${tag}`)
    const tasks = opts?.tasks ?? [{ toolUseId: `toolu_${tag}`, taskId: `bg_${tag}` }]
    journalDb.admitUserMessage(clientMessageId, body, NOW)
    await journalDb.acceptUserDispatch(clientMessageId, userUuid, NOW + 5)
    frame(NOW, { type: 'system', subtype: 'init', uuid: `init-${userUuid}` })
    frame(
      NOW + 10,
      {
        type: 'user',
        uuid: userUuid,
        message: { role: 'user', content: [{ type: 'text', text: 'start' }] }
      },
      { startsTurn: true, clientMessageId, startedSend: { clientMessageId, requestedAt: NOW } }
    )
    await notifyWorking(NOW + 10)
    tasks.forEach((task, idx) => {
      frame(NOW + 20 + idx * 5, bgBashFrame(`a-${userUuid}-${idx}`, task.toolUseId, task.command))
      frame(NOW + 22 + idx * 5, taskStartedFrame(task.taskId, task.toolUseId))
    })
    frame(NOW + 40, assistantTextFrame(`a-${userUuid}-reply`, 'Running in background.'))
    frame(NOW + 50, resultFrame(`r-${userUuid}`, 'Running in background.'))
    await finishTurn(userUuid, NOW + 50)
    const turnItemId = (await readTurnRow(userUuid))!.itemId
    events = []
    return turnItemId
  }

  async function runFollowupTurn(input: {
    updateUuid?: string
    wakeUuid: string
    taskId: string
    toolUseId?: string
    summary?: string
    text?: string
    at: number
    beforeFinish?: () => void
  }) {
    if (input.updateUuid) {
      frame(input.at - 5, taskUpdatedFrame(input.updateUuid, input.taskId, input.at - 5))
    }
    frame(
      input.at,
      taskNotificationFrame(input.wakeUuid, input.taskId, input.toolUseId, input.summary)
    )
    await notifyWorking(input.updateUuid ? input.at - 5 : input.at)
    if (input.text !== undefined) {
      frame(input.at + 100, assistantTextFrame(`a-${input.wakeUuid}`, input.text))
    }
    frame(input.at + 200, resultFrame(`r-${input.wakeUuid}`, input.text ?? ''))
    input.beforeFinish?.()
    await finishTurn(input.updateUuid ?? input.wakeUuid, input.at + 200)
  }

  function beginBusyCommand(turnId: string, at: number) {
    translator.beginCommand({
      providerSessionId: CLAUDE_SESSION,
      clientMessageId: `msg-${turnId}`,
      sentUuid: `sent-${turnId}`,
      turnId,
      identity: { provider: 'orca', clientMessageId: `row-${turnId}` },
      resultIdentity: { provider: 'orca', clientMessageId: `res-${turnId}` },
      running: {
        kind: 'turn',
        turnId,
        state: 'running',
        startedAt: at,
        userItemId: `orca:${turnId}`
      }
    })
  }

  async function runLocalNote(uuid: string, text: string, at: number) {
    frame(at, assistantTextFrame(uuid, text))
    frame(at + 100, resultFrame(`r-${uuid}`, text))
    await finishTurn(uuid, at + 100)
    return readAgentJournalTurn((await readTurnRow(uuid))?.body)
  }

  const wake = (
    wakeUuid: string,
    taskId: string,
    toolUseId?: string,
    text?: string,
    at = NOW + 5_000
  ) => runFollowupTurn({ wakeUuid, taskId, toolUseId, text, at })

  return {
    paneKey,
    translator: () => translator,
    setLink: (patch: Partial<ExternalConversationLink>) => {
      link = { ...link, ...patch }
      folderRecord = { ...folderRecord, externalConversations: [link] }
    },
    onNextWorkersRead: (hook: () => void) => {
      nextWorkersReadHook = hook
    },
    frame,
    admitUserMessage: journalDb.admitUserMessage,
    acceptUserDispatch: journalDb.acceptUserDispatch,
    addInterveningTurn: journalDb.addInterveningTurn,
    notifyWorking,
    finishTurn,
    runFollowupTurn,
    wake,
    runLocalNote,
    beginBusyCommand,
    startBg,
    readTurnRow,
    turnOrigin: async (turnId: string) =>
      readAgentJournalTurn((await readTurnRow(turnId))?.body)?.originTurnItemId,
    bootTranslatorAndSeam,
    clearEvents: () => {
      events = []
    },
    deliveryEndCount: () =>
      events.filter((event) => event.kind === 'turn-ended' && event.origin === 'delivery').length,
    postedReplies: () =>
      events
        .filter(
          (event): event is Extract<ConversationEvent, { kind: 'turn-ended' }> =>
            event.kind === 'turn-ended' && typeof event.lastAssistantMessage === 'string'
        )
        .map((event) => ({
          origin: event.origin,
          externalId: event.conversation.externalId,
          message: event.lastAssistantMessage!
        }))
  }
}

describe('Claude background task follow-up routing (PR 1: shared provenance + Slack)', () => {
  it('1. idle follow-up posts to the same Slack thread', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('idle')
    await h.wake('wake-turn-2', 'bg_idle', 'toolu_idle', 'All 42 tests passed.')
    expect(await h.turnOrigin('wake-turn-2')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('All 42 tests passed.'))
  })

  it('2. busy fold-in while another turn is open never tags the busy turn or latches pendingOrigin onto a later turn', async () => {
    const h = await createRealHarness()
    await h.startBg('busy')
    h.beginBusyCommand('cmd-busy-1', NOW + 2_000)
    h.frame(NOW + 2_100, taskNotificationFrame('wake-busy-ignored', 'bg_busy', 'toolu_busy'))
    h.translator().forgetCommand('cmd-busy-1')
    const unrelatedTurn = await h.runLocalNote(
      'a-unrelated-2',
      'Unrelated local note.',
      NOW + 2_200
    )
    expect(unrelatedTurn).not.toBeNull()
    expect(unrelatedTurn?.originTurnItemId).toBeUndefined()
    expect(h.postedReplies()).toEqual([])
  })

  it('3. chained background tasks follow back to the first request and post to its Slack thread', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('chain')
    h.frame(NOW + 5_000, taskNotificationFrame('wake-chain-2', 'bg_chain', 'toolu_chain'))
    await h.notifyWorking(NOW + 5_000)
    h.frame(NOW + 5_100, bgBashFrame('a-chain-2-tool', 'toolu_chain_2', 'pnpm verify'))
    h.frame(NOW + 5_150, taskStartedFrame('bg_chain_2', 'toolu_chain_2'))
    h.frame(NOW + 5_200, assistantTextFrame('a-chain-2-text', 'Stage 1 done, running stage 2.'))
    h.frame(NOW + 5_300, resultFrame('r-chain-2', 'Stage 1 done, running stage 2.'))
    await h.finishTurn('wake-chain-2', NOW + 5_300)
    h.clearEvents()
    await h.wake(
      'wake-chain-3',
      'bg_chain_2',
      'toolu_chain_2',
      'Stage 2 verified: ready to ship.',
      NOW + 10_000
    )
    expect(await h.turnOrigin('wake-chain-3')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Stage 2 verified: ready to ship.'))
  })

  it('4. empty follow-up turn never re-posts Turn 1 earlier prose', async () => {
    const h = await createRealHarness()
    await h.startBg('empty')
    await h.wake('wake-empty-2', 'bg_empty', 'toolu_empty')
    expect(h.postedReplies()).toEqual([])
    expect(h.deliveryEndCount()).toBe(1)
  })

  it('5. bot reply during the follow-up turn suppresses trailing prose (no double post)', async () => {
    const h = await createRealHarness()
    await h.startBg('dedup')
    h.frame(NOW + 5_000, taskNotificationFrame('wake-dedup-2', 'bg_dedup', 'toolu_dedup'))
    await h.notifyWorking(NOW + 5_000)
    connectorPostAttempts.attempted(h.paneKey, 'reply-attempt-1', THREAD.externalId)
    h.frame(NOW + 5_100, assistantTextFrame('a-dedup-2', 'I already posted the deploy update.'))
    h.frame(NOW + 5_200, resultFrame('r-dedup-2', 'I already posted the deploy update.'))
    // connectorPostAttempts captures Date.now at module load; use a fixed future bound so the real singleton matches.
    await h.finishTurn('wake-dedup-2', 4_000_000_000_000)
    expect(h.postedReplies()).toEqual([])
    expect(h.deliveryEndCount()).toBe(1)
  })

  it('6. restart keeps the link from SQLite durable rows and untagged turns stay local', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('restart')
    await h.bootTranslatorAndSeam()
    await h.wake(
      'wake-restart-2',
      'bg_restart',
      undefined,
      'Build finished cleanly after restart.',
      NOW + 10_000
    )
    expect(await h.turnOrigin('wake-restart-2')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Build finished cleanly after restart.'))
    h.clearEvents()
    await h.runLocalNote('a-untagged-3', 'Untagged autonomous note.', NOW + 20_000)
    expect(h.postedReplies()).toEqual([])
  })

  it('7. Home (bot-chat) even with persistedAdopted and Orca-started turns in a Slack chat never post', async () => {
    const home = await createRealHarness({ botKind: 'bot-chat' })
    await home.startBg('home')
    home.setLink({ adoptedTurn: { itemId: 'other-prompt-turn', at: NOW + 1_000 } })
    await home.wake('wake-home-2', 'bg_home', 'toolu_home', 'Home background result.')
    expect(home.postedReplies()).toEqual([])

    const slack = await createRealHarness({ botKind: 'bot' })
    await slack.startBg('local', { body: localOpenerBody('Local Orca background task') })
    await slack.wake('wake-local-2', 'bg_local', 'toolu_local', 'Private local result.')
    expect(slack.postedReplies()).toEqual([])
  })

  it('8. local Orca steer into a follow-up turn suppresses posting to Slack (E5)', async () => {
    const h = await createRealHarness()
    await h.startBg('steer')

    h.frame(NOW + 5_000, taskNotificationFrame('wake-steer-2', 'bg_steer', 'toolu_steer'))
    await h.notifyWorking(NOW + 5_000)
    const turn2ItemId = (await h.readTurnRow('wake-steer-2'))!.itemId
    h.admitUserMessage(
      'msg-local-steer',
      localOpenerBody('Keep this private in Orca'),
      NOW + 5_050,
      {
        kind: 'turn',
        turnItemId: turn2ItemId
      }
    )
    await h.acceptUserDispatch('msg-local-steer', 'u-local-steer', NOW + 5_060, {
      turn: claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'wake-steer-2'),
      via: 'steer'
    })
    h.frame(NOW + 5_100, assistantTextFrame('a-steer-2', 'Private answer to local steer.'))
    h.frame(NOW + 5_200, resultFrame('r-steer-2', 'Private answer to local steer.'))
    await h.finishTurn('wake-steer-2', NOW + 5_200)

    expect(h.postedReplies()).toEqual([])
  })

  it('9. re-linking the chat mid-follow-up stops the reply via live-link re-check (E10)', async () => {
    const h = await createRealHarness()
    await h.startBg('relink')
    await h.runFollowupTurn({
      wakeUuid: 'wake-relink-2',
      taskId: 'bg_relink',
      toolUseId: 'toolu_relink',
      text: 'Build done for thread A.',
      at: NOW + 5_000,
      beforeFinish: () =>
        h.onNextWorkersRead(() => h.setLink({ externalId: OTHER_THREAD.externalId }))
    })
    expect(h.postedReplies()).toEqual([])
  })

  it('10. backgrounded worker-start stays in Orca (bot launcher and plain orca, live and restart) while echo mentioning worker-start and normal tasks post (B2)', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('ws', {
      tasks: [
        {
          toolUseId: 'toolu_ws_launcher',
          taskId: 'bg_ws_launcher',
          command: `cd /repo && ${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start --worktree new-child --spec 'fix it'`
        },
        {
          toolUseId: 'toolu_ws_plain',
          taskId: 'bg_ws_plain',
          command: "orca orchestration worker-start --worktree new-child --spec 'check'"
        },
        {
          toolUseId: 'toolu_ws_restart',
          taskId: 'bg_ws_restart',
          command: `${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start --item 9 --spec 'review'`
        },
        {
          toolUseId: 'toolu_echo_ws',
          taskId: 'bg_echo_ws',
          command: `echo "${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start"`
        },
        { toolUseId: 'toolu_normal', taskId: 'bg_normal', command: 'pnpm test' }
      ]
    })

    for (const [wakeUuid, taskId, toolUseId, at] of [
      ['wake-ws-launcher', 'bg_ws_launcher', 'toolu_ws_launcher', NOW + 5_000],
      ['wake-ws-plain', 'bg_ws_plain', 'toolu_ws_plain', NOW + 5_500]
    ] as const) {
      await h.runFollowupTurn({ wakeUuid, taskId, toolUseId, text: 'Worker launched.', at })
      expect(await h.turnOrigin(wakeUuid)).toBeUndefined()
      expect(h.postedReplies()).toEqual([])
    }

    await h.wake('wake-echo-ws', 'bg_echo_ws', 'toolu_echo_ws', 'Echo finished.', NOW + 6_000)
    expect(await h.turnOrigin('wake-echo-ws')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Echo finished.'))
    h.clearEvents()

    await h.wake('wake-normal', 'bg_normal', 'toolu_normal', 'All checks green.', NOW + 6_500)
    expect(await h.turnOrigin('wake-normal')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('All checks green.'))

    await h.bootTranslatorAndSeam()
    await h.wake(
      'wake-ws-restart',
      'bg_ws_restart',
      undefined,
      'Worker started after restart.',
      NOW + 10_000
    )
    expect(await h.turnOrigin('wake-ws-restart')).toBeUndefined()
    expect(h.postedReplies()).toEqual([])
  })

  it('11. task_updated(completed) followed 5ms later by task_notification posts for Bash, keeps worker-start in Orca, and stays untagged when busy', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('updated', {
      tasks: [
        { toolUseId: 'toolu_upd_bash', taskId: 'bg_upd_bash', command: 'sleep 60 && echo DONE' },
        {
          toolUseId: 'toolu_upd_ws',
          taskId: 'bg_upd_ws',
          command: `sleep 20 && ${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start --worktree new-child --spec 'noop'`
        },
        { toolUseId: 'toolu_upd_busy', taskId: 'bg_upd_busy', command: 'sleep 30 && echo BUSY' }
      ]
    })

    await h.runFollowupTurn({
      updateUuid: 'upd-bash-2',
      wakeUuid: 'notif-bash-2',
      taskId: 'bg_upd_bash',
      toolUseId: 'toolu_upd_bash',
      summary: 'Background command "sleep 60 && echo DONE" completed (exit code 0)',
      text: 'Background command finished and printed DONE.',
      at: NOW + 5_000
    })
    expect(await h.turnOrigin('upd-bash-2')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Background command finished and printed DONE.'))
    h.clearEvents()

    await h.runFollowupTurn({
      updateUuid: 'upd-ws-2',
      wakeUuid: 'notif-ws-2',
      taskId: 'bg_upd_ws',
      toolUseId: 'toolu_upd_ws',
      text: 'Worker started and settled.',
      at: NOW + 6_000
    })
    expect(await h.turnOrigin('upd-ws-2')).toBeUndefined()
    expect(h.postedReplies()).toEqual([])

    h.beginBusyCommand('cmd-upd-busy', NOW + 7_000)
    h.frame(NOW + 7_095, taskUpdatedFrame('upd-busy-ignored', 'bg_upd_busy', NOW + 7_095))
    h.frame(
      NOW + 7_100,
      taskNotificationFrame('notif-busy-ignored', 'bg_upd_busy', 'toolu_upd_busy')
    )
    h.translator().forgetCommand('cmd-upd-busy')
    const unrelated = await h.runLocalNote('a-upd-unrelated', 'Unrelated local note.', NOW + 7_200)
    expect(unrelated).not.toBeNull()
    expect(unrelated?.originTurnItemId).toBeUndefined()
    expect(h.postedReplies()).toEqual([])
  })

  it('12. long gap exceeding the 64 MiB operation-window limit still resolves the origin opener and posts to Slack', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('longgap')
    // 34 * 2 MiB = 68 MiB of un-cuttable assistant message rows in Turn 2 exceeds the 64 MiB
    // operation-window reply limit, followed by a small Turn 3 so the head window stays small.
    const twoMiB = 'x'.repeat(2 * 1024 * 1024)
    await h.addInterveningTurn('heavy-gap', NOW + 1_000, { count: 34, bodyText: twoMiB })
    await h.addInterveningTurn('tail-gap', NOW + 2_000)

    await h.wake(
      'wake-longgap-2',
      'bg_longgap',
      'toolu_longgap',
      'Finished after long chat gap.',
      NOW + 5_000
    )
    expect(await h.turnOrigin('wake-longgap-2')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Finished after long chat gap.'))
  })

  it('13. mirrored Orca-started follow-up posts while mirroring is on, stops when mirroring is turned off, and Slack-started follow-up still posts with mirroring off', async () => {
    const h = await createRealHarness()
    const openerId = agentJournalSubmissionKey('msg-mirror')
    h.setLink({
      mirror: true,
      mirrorChosen: true,
      mirrorPosts: { [openerId]: { state: 'posted', at: NOW } }
    })
    await h.startBg('mirror', {
      body: localOpenerBody('Mirrored prompt from Orca'),
      tasks: [
        { toolUseId: 'toolu_m_on', taskId: 'bg_m_on', command: 'pnpm test' },
        { toolUseId: 'toolu_m_off', taskId: 'bg_m_off', command: 'pnpm test' },
        { toolUseId: 'toolu_m_mid', taskId: 'bg_m_mid', command: 'pnpm test' }
      ]
    })

    await h.wake('wake-m-on', 'bg_m_on', 'toolu_m_on', 'Posted while mirror on.', NOW + 4_000)
    expect(h.postedReplies()).toEqual(posted('Posted while mirror on.'))
    h.clearEvents()

    // Turning mirroring off mid-follow-up must stop delivery via the live-link check.
    await h.runFollowupTurn({
      wakeUuid: 'wake-m-mid',
      taskId: 'bg_m_mid',
      toolUseId: 'toolu_m_mid',
      text: 'Must stay in Orca after mid-turn mirror off.',
      at: NOW + 5_000,
      beforeFinish: () => h.onNextWorkersRead(() => h.setLink({ mirror: false }))
    })
    expect(h.postedReplies()).toEqual([])

    // Mirroring already off ("Only in Orca"): follow-up must stay in Orca despite historical mirrorPosts.
    await h.wake('wake-m-off', 'bg_m_off', 'toolu_m_off', 'Must stay in Orca.', NOW + 6_000)
    expect(h.postedReplies()).toEqual([])

    // A background task opened by a Slack message still replies to Slack even with mirroring off.
    await h.startBg('slack-with-mirror-off')
    await h.wake(
      'wake-slack-mirror-off',
      'bg_slack-with-mirror-off',
      'toolu_slack-with-mirror-off',
      'Slack-originated task still replies.',
      NOW + 8_000
    )
    expect(h.postedReplies()).toEqual(posted('Slack-originated task still replies.'))
  })

  it('14. timeout-wrapped worker-start stays in Orca (plain, launcher, flags, env, and restart) while timeout-wrapped normal commands and echo still post', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBg('ws-timeout', {
      tasks: [
        {
          toolUseId: 'toolu_t_plain',
          taskId: 'bg_t_plain',
          command: "timeout 600 orca orchestration worker-start --worktree new-child --spec 'fix'"
        },
        {
          toolUseId: 'toolu_t_launcher',
          taskId: 'bg_t_launcher',
          command: `timeout 600 ${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start --worktree new-child --spec 'fix'`
        },
        {
          toolUseId: 'toolu_t_flags_restart',
          taskId: 'bg_t_flags_restart',
          command: `env FOO=1 timeout -k 5 --signal=TERM 600 ${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start --item 9 --spec 'review'`
        },
        {
          toolUseId: 'toolu_t_gtimeout',
          taskId: 'bg_t_gtimeout',
          command:
            "cd /repo && gtimeout --foreground 30 orca orchestration worker-start --spec 'go'"
        },
        {
          toolUseId: 'toolu_t_echo',
          taskId: 'bg_t_echo',
          command: `timeout 600 echo "${ORCA_CLI_SHELL_LAUNCHER} orchestration worker-start"`
        },
        {
          toolUseId: 'toolu_t_normal',
          taskId: 'bg_t_normal',
          command: 'timeout 600 pnpm test'
        }
      ]
    })

    for (const [wakeUuid, taskId, toolUseId, at] of [
      ['wake-t-plain', 'bg_t_plain', 'toolu_t_plain', NOW + 5_000],
      ['wake-t-launcher', 'bg_t_launcher', 'toolu_t_launcher', NOW + 5_500],
      ['wake-t-gtimeout', 'bg_t_gtimeout', 'toolu_t_gtimeout', NOW + 6_000]
    ] as const) {
      await h.runFollowupTurn({ wakeUuid, taskId, toolUseId, text: 'Worker launched.', at })
      expect(await h.turnOrigin(wakeUuid)).toBeUndefined()
      expect(h.postedReplies()).toEqual([])
    }

    await h.wake('wake-t-echo', 'bg_t_echo', 'toolu_t_echo', 'Echo done.', NOW + 6_500)
    expect(await h.turnOrigin('wake-t-echo')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Echo done.'))
    h.clearEvents()

    await h.wake('wake-t-normal', 'bg_t_normal', 'toolu_t_normal', 'Tests green.', NOW + 7_000)
    expect(await h.turnOrigin('wake-t-normal')).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual(posted('Tests green.'))

    await h.bootTranslatorAndSeam()
    await h.wake(
      'wake-t-flags-restart',
      'bg_t_flags_restart',
      undefined,
      'Worker started after restart.',
      NOW + 10_000
    )
    expect(await h.turnOrigin('wake-t-flags-restart')).toBeUndefined()
    expect(h.postedReplies()).toEqual([])
  })
})
