import { afterEach, describe, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  type AgentChatPermissionChoice
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { readAgentPermissionNextMessageFrame } from '../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function pickPermission(current: QueuedMessageTestRig, value: AgentChatPermissionChoice) {
  const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
  const result = await current.host.setOption(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(
        { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value },
        'agentSession.setOption',
        hostTestOperationId()
      ),
      expectedRuntimeFence: fence
    },
    key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
    value
  })
  expect(result).toMatchObject({ ok: true })
}

async function permissionNotices(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items
    .filter(
      (item) =>
        item.body.kind === 'status' &&
        readAgentPermissionNextMessageFrame(item.body.providerFrame) !== null
    )
    .map((item) => {
      if (item.body.kind !== 'status') {
        throw new Error('unexpected item kind')
      }
      return {
        itemId: item.itemId,
        tone: item.body.tone,
        presentation: item.body.presentation,
        turnScope: item.turnScope,
        notice: readAgentPermissionNextMessageFrame(item.body.providerFrame)
      }
    })
}

const TURN_1_IDENTITY = { provider: 'claude' as const, sessionId: THREAD, uuid: 'turn-1' }
const TURN_1_KEY = agentJournalItemKey(TURN_1_IDENTITY)

async function startRunningClaudeChat(options?: { initialPermission?: AgentChatPermissionChoice }) {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true
  })
  rig = current
  if (options?.initialPermission) {
    await pickPermission(current, options.initialPermission)
  }
  const sendId = await current.workingSend()
  await current.settleAccepted(sendId, 'one')
  current.providerEvents().appendItem(
    TURN_1_IDENTITY,
    {
      kind: 'turn',
      turnId: 'turn-1',
      state: 'running',
      userItemId: agentJournalSubmissionKey(sendId)
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.host.flushStreamedEvents(SESSION)
  return current
}

describe('deferred permission-mode notice during a running reply', () => {
  it('writes a turn-scoped notice for Ask or Own-settings Claude replies, revises it in place on another deferred pick, and removes it when switched back', async () => {
    const current = await startRunningClaudeChat({ initialPermission: 'ask' })

    await pickPermission(current, 'full-access')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([
        expect.objectContaining({
          tone: 'notice',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          turnScope: { kind: 'turn', turnItemId: TURN_1_KEY },
          notice: { mode: 'full-access', agent: 'claude' }
        })
      ])
    })
    const [first] = await permissionNotices(current)

    await pickPermission(current, 'accept-edits')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([
        expect.objectContaining({
          itemId: first!.itemId,
          turnScope: { kind: 'turn', turnItemId: TURN_1_KEY },
          notice: { mode: 'accept-edits', agent: 'claude' }
        })
      ])
    })

    await pickPermission(current, 'ask')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([])
    })
  })

  it('writes no notice when the chat is idle or when provider policy permanently refuses the mode', async () => {
    const current = await startRunningClaudeChat({ initialPermission: 'own' })
    current.adapter.permissionModeRefusedByPolicy = (_id, mode) => mode === 'full-access'
    current.adapter.applyPermissionMode = async ({ mode }) => {
      if (mode === 'full-access') {
        throw new Error(
          'Cannot set permission mode to bypassPermissions because it is disabled by settings'
        )
      }
    }

    await pickPermission(current, 'full-access')
    await current.host.collaboratorsForTests().tasks.drainAttaches()
    expect(await permissionNotices(current)).toEqual([])

    current.adapter.permissionModeRefusedByPolicy = () => false
    const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
    await session.journal.appendItem(
      TURN_1_IDENTITY,
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: NOW + 1
      },
      { fence: session.child!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    await pickPermission(current, 'full-access')
    await current.host.collaboratorsForTests().tasks.drainAttaches()
    expect(await permissionNotices(current)).toEqual([])
  })

  it('keeps distinct turn-scoped notices across separate turns without overwriting an earlier turn', async () => {
    const current = await startRunningClaudeChat({ initialPermission: 'ask' })
    const session = current.host.collaboratorsForTests().sessions.get(SESSION)!

    await pickPermission(current, 'full-access')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([
        expect.objectContaining({
          turnScope: { kind: 'turn', turnItemId: TURN_1_KEY },
          notice: { mode: 'full-access', agent: 'claude' }
        })
      ])
    })

    await session.journal.appendItem(
      TURN_1_IDENTITY,
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: NOW + 1
      },
      { fence: session.child!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const turn2Identity = { provider: 'claude' as const, sessionId: THREAD, uuid: 'turn-2' }
    const turn2Key = agentJournalItemKey(turn2Identity)
    current
      .providerEvents()
      .appendItem(
        turn2Identity,
        { kind: 'turn', turnId: 'turn-2', state: 'running', userItemId: 'submission:other' },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await current.host.flushStreamedEvents(SESSION)

    await pickPermission(current, 'accept-edits')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([
        expect.objectContaining({
          turnScope: { kind: 'turn', turnItemId: TURN_1_KEY },
          notice: { mode: 'full-access', agent: 'claude' }
        }),
        expect.objectContaining({
          turnScope: { kind: 'turn', turnItemId: turn2Key },
          notice: { mode: 'accept-edits', agent: 'claude' }
        })
      ])
    })
  })

  it('drops the notice if the turn completes or the provider converges during preparation before commit', async () => {
    const current = await startRunningClaudeChat({ initialPermission: 'ask' })
    let running: AgentChatPermissionChoice = 'ask'
    current.adapter.runningPermissionMode = () => running
    const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
    const origItemBody = session.journal.reads.itemBody.bind(session.journal.reads)

    // Provider converges during the preparation's itemBody await: write must drop.
    const paused = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let armed = true
    session.journal.reads.itemBody = async (itemId) => {
      const body = await origItemBody(itemId)
      if (armed && itemId === TURN_1_KEY) {
        armed = false
        session.journal.reads.itemBody = origItemBody
        paused.resolve()
        await release.promise
      }
      return body
    }

    await pickPermission(current, 'full-access')
    await paused.promise
    running = 'full-access'
    release.resolve()
    await current.host.collaboratorsForTests().tasks.drainAttaches()
    expect(await permissionNotices(current)).toEqual([])

    // Turn completes before the preparation runs: write must drop.
    running = 'ask'
    const origReadWork = session.journal.readWork.bind(session.journal)
    const workPaused = Promise.withResolvers<void>()
    const releaseWork = Promise.withResolvers<void>()
    let workArmed = true
    session.journal.readWork = async (capture, operation, signal) => {
      const answer = await origReadWork(capture, operation, signal)
      if (workArmed && operation.kind === 'turn') {
        workArmed = false
        session.journal.readWork = origReadWork
        workPaused.resolve()
        await releaseWork.promise
      }
      return answer
    }
    await pickPermission(current, 'full-access')
    await workPaused.promise
    await session.journal.appendItem(
      TURN_1_IDENTITY,
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: NOW + 2
      },
      { fence: session.child!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    releaseWork.resolve()
    await current.host.collaboratorsForTests().tasks.drainAttaches()
    expect(await permissionNotices(current)).toEqual([])
  })

  it('aborts superseded work reads immediately and recovers durable notices after journal reopen', async () => {
    const current = await startRunningClaudeChat({ initialPermission: 'ask' })
    const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
    const origReadWork = session.journal.readWork.bind(session.journal)
    let observedAbort = false
    const firstReadStarted = Promise.withResolvers<void>()
    let interceptOnce = true
    session.journal.readWork = (capture, operation, signal) => {
      if (interceptOnce && operation.kind === 'turn') {
        interceptOnce = false
        session.journal.readWork = origReadWork
        firstReadStarted.resolve()
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              observedAbort = true
              reject(new Error('aborted'))
            },
            { once: true }
          )
        })
      }
      return origReadWork(capture, operation, signal)
    }

    await pickPermission(current, 'full-access')
    await firstReadStarted.promise
    await pickPermission(current, 'accept-edits')
    await eventually(async () => {
      expect(observedAbort).toBe(true)
      expect(await permissionNotices(current)).toEqual([
        expect.objectContaining({
          turnScope: { kind: 'turn', turnItemId: TURN_1_KEY },
          notice: { mode: 'accept-edits', agent: 'claude' }
        })
      ])
    })

    // Reopen a real journal handle on the same SQLite database (no in-memory WeakMap state).
    const reopened = await AgentSessionJournal.open({
      database: current.host.deps.journalDatabase,
      identity: session.journal.identity,
      keptWriter: true
    })
    const oldJournal = session.journal
    Object.defineProperty(session, 'journal', { value: reopened, configurable: true })
    await oldJournal.close()

    await pickPermission(current, 'ask')
    await eventually(async () => {
      expect(await permissionNotices(current)).toEqual([])
    })
  })
})
