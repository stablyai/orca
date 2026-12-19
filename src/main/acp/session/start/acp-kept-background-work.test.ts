import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionTransitionStep } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { ProviderRelayIdleStop } from '../../../daemon/provider-relay/provider-relay-idle-stop'
import { policyFor } from '../../../provider-relay/provider-relay-detach-policy-for'
import {
  providerKey,
  ProviderTimelineRows
} from '../../../native-chat/agent-session-timeline/provider-timeline-rows'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { backgroundTaskJournalBody } from '../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import {
  isBackgroundTaskBlock,
  type NativeChatBackgroundTaskBlock
} from '../../../../shared/native-chat/native-chat-types'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { acpLaunchSpecFor } from '../../launch/acp-launch-registry'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { acpRelayWorkMarkers } from '../../process/acp-relay-work-markers'
import type { AcpSessionEvent } from '../../protocol/acp-session-events'
import { routeAcpSessionEvent } from '../../timeline/acp-session-event-routing'
import {
  acpChildConfirmIdle,
  acpChildReconcileStaleWork,
  acpChildRelayOpenWork
} from '../acp-child-relay-open-work'
import { carryKeptAcpBackgroundWork } from './acp-kept-background-work'

const SESSION = 'chat'
const PROVIDER_SESSION = 'oc-session-1'
const SPEC = acpLaunchSpecFor('opencode2')!
const journals = createTrackedJournalOpener()
const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const T0 = 1_800_000_000_000
const MIN = 60_000
const TURN_END = T0 + 3
type TestJournal = Awaited<ReturnType<typeof openJournal>>

function lane(steps: StructuredAgentSessionTransitionStep[] = []) {
  return new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        steps.push(...transition.steps)
        transition.onPublished?.()
        return { accepted: true }
      }
    },
    sessionId: SESSION,
    agent: 'opencode2',
    agentName: 'OpenCode',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION,
    dialect: SPEC.dialect,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    },
    now: () => T0
  })
}

function backgroundBlocks(
  events: readonly ProviderTimelineEvent[]
): NativeChatBackgroundTaskBlock[] {
  return events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'message'
      ? event.body.blocks.filter(isBackgroundTaskBlock)
      : []
  )
}

async function openJournal() {
  const root = await mkdtemp(join(tmpdir(), 'orca-kept-background-'))
  roots.push(root)
  return journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'ws',
      hostId: 'local',
      agent: 'opencode2',
      providerHandle: { transport: 'acp', agent: 'opencode2', nativeId: PROVIDER_SESSION }
    },
    stateDirectory: root,
    now: () => T0
  })
}

async function reopenKeptJournal(journal: TestJournal, now: number) {
  return journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'ws',
      hostId: 'local',
      agent: 'opencode2',
      providerHandle: { transport: 'acp', agent: 'opencode2', nativeId: PROVIDER_SESSION }
    },
    stateDirectory: journal.stateDirectory,
    now: () => now,
    keptWriter: true
  })
}

function persistedLane(journal: TestJournal, at: number) {
  const events = createDeferredStructuredAgentSessionEventSink({
    sessionId: SESSION,
    logger: createStructuredAgentSessionLogger()
  })
  events.bind({ journal, fence: 1, publish: () => {} })
  const sink = providerTimelineSink(events.sink)
  if (!sink) {
    throw new Error('expected a journal timeline sink')
  }
  const instance = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'opencode2',
    agentName: 'OpenCode',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION,
    dialect: SPEC.dialect,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    },
    now: () => at
  })
  return { lane: instance, events, options: new AcpStructuredOptions(SPEC.dialect) }
}

async function taskRows(journal: TestJournal) {
  const items = await readTestJournalItems(journal)
  return items.flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks
          .filter(isBackgroundTaskBlock)
          .map((block) => ({ itemId: item.itemId, block }))
      : []
  )
}

function taskBlock(
  taskId: string,
  state: NativeChatBackgroundTaskBlock['state'],
  overrides: Partial<NativeChatBackgroundTaskBlock> = {}
): NativeChatBackgroundTaskBlock {
  return {
    type: 'background-task',
    taskId,
    parentToolUseId: `call_${taskId}`,
    kind: 'command',
    label: 'gh run watch',
    state,
    startedAt: T0 - 120 * MIN,
    ...overrides
  }
}

async function appendTaskRow(
  journal: TestJournal,
  namespace: string,
  block: NativeChatBackgroundTaskBlock,
  observedAt: number
) {
  const rows = new ProviderTimelineRows({
    scheme: createLegacyProviderTimelineIdentityScheme({
      agent: 'opencode2',
      sessionId: SESSION
    }),
    generation: '',
    namespace
  })
  const { identity } = rows.item('item', providerKey(`background-task:${block.taskId}`), namespace)
  await journal.appendItem(identity, backgroundTaskJournalBody(block), {
    fence: 1,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    observedAt
  })
}

function shellReceipt(
  sessionId: string,
  toolCallId: string,
  metadata: Record<string, unknown>
): AcpSessionEvent {
  return {
    kind: 'known',
    notification: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        rawOutput: { metadata }
      }
    }
  }
}

function addTurn(journal: TestJournal, turnId: string, from: number, to: number) {
  return journal.appendItem(
    { provider: 'legacy', agent: 'opencode2', sessionId: SESSION, recordId: `turn:${turnId}` },
    agentJournalTurnBody({
      turnId,
      state: 'completed',
      outcome: 'success',
      startedAt: from,
      completedAt: to
    }),
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE, observedAt: to }
  )
}

/** Save the row an ordinary turn left: the shell launched and the turn ended silently. */
async function silentTurn() {
  const journal = await openJournal()
  const first = lane()
  first.translator.openPrompt('m1', T0)
  first.translator.notification(
    'session/update',
    {
      sessionId: PROVIDER_SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'gh run watch', background: true }
      }
    },
    T0 + 1
  )
  const launched = first.translator.notification(
    'session/update',
    {
      sessionId: PROVIDER_SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      }
    },
    T0 + 2
  )
  const ended = first.translator.promptResult('m1', { stopReason: 'end_turn' }, TURN_END)
  const saved = backgroundBlocks([...launched, ...ended]).at(-1)
  if (!saved) {
    throw new Error('expected the turn to save the background task row')
  }
  await appendTaskRow(journal, PROVIDER_SESSION, { ...saved, startedAt: T0 - 120 * MIN }, T0)
  await addTurn(journal, 'turn-1', T0, TURN_END)
  return {
    journal,
    row: { ...saved, startedAt: T0 - 120 * MIN },
    openWork: acpChildRelayOpenWork(child(first, journal)) ?? {}
  }
}

function child(
  laneInstance: AcpStructuredLane,
  journal: TestJournal,
  openWork: Record<string, string[][]> = { 'wake-task': [['sh_1']] }
): AcpStructuredChild {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child double carrying the kept connection, lane, and journal reads carryKeptAcpBackgroundWork uses.
  return {
    sessionId: SESSION,
    ended: false,
    journalClosed: null,
    spec: { agent: 'opencode2', dialect: SPEC.dialect },
    lane: laneInstance,
    turns: { running: false },
    events: {
      journalHistory: () => ({
        cursor: journal.cursor,
        reads: journal.reads,
        readInOrder: journal.readInOrder.bind(journal)
      })
    },
    connection: {
      kept: {
        openWork: (group: string, ended?: boolean) =>
          ended ? [] : (openWork[group] ?? []).flatMap((key) => key[0] ?? [])
      },
      exited: false,
      closed: false
    }
  } as unknown as AcpStructuredChild
}

function keptWorkState() {
  const markers = acpRelayWorkMarkers('opencode2')
  let attached = false
  const idle = new ProviderRelayIdleStop({
    attached: () => attached,
    live: () => true,
    pendingCount: () => 0,
    unacked: () => [],
    stop: () => {}
  })
  return {
    attach(): Record<string, string[][]> {
      attached = true
      idle.disarm()
      return idle.carriedWork().openWork ?? {}
    },
    detach(open: Record<string, string[][]>) {
      attached = false
      idle.arm(policyFor(markers, open))
    }
  }
}

it('resumes a kept shell’s silence deadline instead of restarting it on each reattach', async () => {
  vi.useFakeTimers()
  const { journal, row } = await silentTurn()
  // A shell that started two hours before the turn ended must not expire because of its start.
  expect(row.startedAt).toBe(T0 - 120 * MIN)

  vi.setSystemTime(TURN_END + 30 * MIN)
  const first = lane()
  await carryKeptAcpBackgroundWork(child(first, journal), 'opencode2')
  expect(first.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
  expect(acpChildReconcileStaleWork(child(first, journal), TURN_END + 59 * MIN)).toBe(false)

  vi.setSystemTime(TURN_END + 45 * MIN)
  const secondSteps: StructuredAgentSessionTransitionStep[] = []
  const second = lane(secondSteps)
  await carryKeptAcpBackgroundWork(child(second, journal), 'opencode2')
  expect(second.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
  expect(acpChildReconcileStaleWork(child(second, journal), TURN_END + 59 * MIN)).toBe(false)
  expect(acpChildReconcileStaleWork(child(second, journal), TURN_END + 60 * MIN)).toBe(true)
  expect(second.translator.backgroundTasks.runningIds).toEqual([])
  expect(
    secondSteps.flatMap((step) => {
      const resolution = step.kind === 'item' ? step.resolution : undefined
      const body = resolution && 'body' in resolution ? resolution.body : undefined
      return body?.kind === 'message' ? body.blocks.filter(isBackgroundTaskBlock) : []
    })
  ).toMatchObject([{ taskId: 'sh_1', state: 'unverifiable' }])

  vi.setSystemTime(TURN_END + 75 * MIN)
  const third = lane()
  await carryKeptAcpBackgroundWork(child(third, journal), 'opencode2')
  expect(acpChildReconcileStaleWork(child(third, journal), TURN_END + 75 * MIN)).toBe(true)
  expect(third.translator.backgroundTasks.runningIds).toEqual([])
})

it('renews the deadline for real activity and still accepts a late terminal receipt', async () => {
  vi.useFakeTimers()
  const { journal } = await silentTurn()
  await addTurn(journal, 'turn-2', TURN_END + 30 * MIN, TURN_END + 40 * MIN)

  vi.setSystemTime(TURN_END + 70 * MIN)
  const reattached = lane()
  await carryKeptAcpBackgroundWork(child(reattached, journal), 'opencode2')
  expect(acpChildReconcileStaleWork(child(reattached, journal), TURN_END + 99 * MIN)).toBe(false)
  expect(acpChildReconcileStaleWork(child(reattached, journal), TURN_END + 100 * MIN)).toBe(true)

  const late = backgroundBlocks(
    reattached.translator.backgroundTasks.translate(
      [{ taskId: 'sh_1', state: 'done', settledAt: TURN_END + 101 * MIN }],
      { thread: PROVIDER_SESSION },
      TURN_END + 101 * MIN
    )
  )
  expect(late).toMatchObject([{ taskId: 'sh_1', state: 'done' }])
  expect(reattached.translator.backgroundTasks.runningIds).toEqual([])
})

it('settles an expired shell from a late knownOnly receipt in a rebuilt kept translator', async () => {
  const { journal, openWork: turnEndOpenWork } = await silentTurn()
  expect(turnEndOpenWork).toEqual({
    task: [],
    'wake-task': [['sh_1']],
    subagent: []
  })
  const daemonWork = keptWorkState()
  daemonWork.detach(turnEndOpenWork)
  const openAt45 = daemonWork.attach()
  expect(openAt45['wake-task']).toEqual([['sh_1']])
  const reattached = persistedLane(journal, TURN_END + 45 * MIN)
  const child45 = child(reattached.lane, journal, openAt45)
  await carryKeptAcpBackgroundWork(child45, 'opencode2')
  expect(reattached.lane.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
  expect(reattached.lane.translator.backgroundTasks.wakePinnedIds).toEqual(['sh_1'])
  expect(acpChildReconcileStaleWork(child45, TURN_END + 59 * MIN)).toBe(false)
  expect(acpChildReconcileStaleWork(child45, TURN_END + 60 * MIN)).toBe(true)
  expect(await reattached.events.drained()).toEqual({ ok: true })
  expect(reattached.lane.translator.backgroundTasks.runningIds).toEqual([])
  expect(reattached.lane.translator.backgroundTasks.wakePinnedIds).toEqual([])
  const expired = await taskRows(journal)
  expect(expired).toHaveLength(1)
  expect(expired[0]?.block).toMatchObject({
    taskId: 'sh_1',
    state: 'unverifiable',
    label: 'gh run watch',
    startedAt: T0 - 120 * MIN
  })
  const openAtRetire = acpChildRelayOpenWork(child45) ?? {}
  expect(openAtRetire).toEqual({ task: [], subagent: [] })
  daemonWork.detach(openAtRetire)
  reattached.events.close()
  await journal.close()

  const keptJournal = await reopenKeptJournal(journal, TURN_END + 75 * MIN)
  const openAt75 = daemonWork.attach()
  expect(openAt75['wake-task'] ?? []).toEqual([])
  expect(openAt75.task ?? []).toEqual([])
  const rebuilt = persistedLane(keptJournal, TURN_END + 75 * MIN)
  const child75 = child(rebuilt.lane, keptJournal, openAt75)
  await carryKeptAcpBackgroundWork(child75, 'opencode2')
  expect(rebuilt.lane.translator.backgroundTasks.runningIds).toEqual([])
  expect(rebuilt.lane.translator.backgroundTasks.wakePinnedIds).toEqual([])
  expect(acpChildReconcileStaleWork(child75, TURN_END + 75 * MIN)).toBe(false)
  expect(acpChildReconcileStaleWork(child75, TURN_END + 76 * MIN)).toBe(false)
  expect(acpChildRelayOpenWork(child75)).toEqual({ task: [], subagent: [] })
  expect(acpChildConfirmIdle(child75, TURN_END + 76 * MIN)).toBeUndefined()
  expect(await rebuilt.events.drained()).toEqual({ ok: true })
  expect(await taskRows(keptJournal)).toEqual(expired)

  const receiptAt = TURN_END + 76 * MIN
  routeAcpSessionEvent(
    { lane: rebuilt.lane, options: rebuilt.options },
    shellReceipt(PROVIDER_SESSION, 'call_shell_exit', {
      status: 'completed',
      shellID: 'sh_1',
      exit: 0
    }),
    receiptAt
  )
  expect(await rebuilt.events.drained()).toEqual({ ok: true })
  const settled = await taskRows(keptJournal)
  expect(settled).toHaveLength(1)
  expect(settled[0]?.itemId).toBe(expired[0]?.itemId)
  expect(settled[0]?.block).toMatchObject({
    taskId: 'sh_1',
    state: 'done',
    label: 'gh run watch',
    startedAt: T0 - 120 * MIN,
    settledAt: receiptAt
  })
  expect(rebuilt.lane.translator.backgroundTasks.runningIds).toEqual([])
  expect(rebuilt.lane.translator.backgroundTasks.wakePinnedIds).toEqual([])
  expect(acpChildRelayOpenWork(child75)).toEqual({ task: [], subagent: [] })
  rebuilt.events.close()
})

it('does not misidentify unknown, other-namespace, or already terminated tasks after rebuild', async () => {
  const journal = await openJournal()
  await appendTaskRow(journal, PROVIDER_SESSION, taskBlock('sh_live', 'unverifiable'), TURN_END)
  await appendTaskRow(
    journal,
    PROVIDER_SESSION,
    taskBlock('sh_done', 'done', { settledAt: TURN_END - MIN }),
    TURN_END - MIN
  )
  await appendTaskRow(journal, 'oc-session-other', taskBlock('sh_other', 'unverifiable'), TURN_END)
  await addTurn(journal, 'turn-1', T0, TURN_END)
  const rebuilt = persistedLane(journal, TURN_END + 75 * MIN)
  const rebuiltChild = child(rebuilt.lane, journal, {
    'wake-task': ['sh_live', 'sh_done', 'sh_other', 'sh_unknown'].map((id) => [id])
  })
  await carryKeptAcpBackgroundWork(rebuiltChild, 'opencode2')
  expect(rebuilt.lane.translator.backgroundTasks.runningIds).toEqual([])
  expect(rebuilt.lane.translator.backgroundTasks.wakePinnedIds).toEqual([])
  const before = await taskRows(journal)
  expect(before.map(({ block }) => `${block.taskId}:${block.state}`).sort()).toEqual([
    'sh_done:done',
    'sh_live:unverifiable',
    'sh_other:unverifiable'
  ])
  const otherRow = before.find(({ block }) => block.taskId === 'sh_other')

  const at76 = TURN_END + 76 * MIN
  expect(
    rebuilt.lane.translator.backgroundTasks.translate(
      [{ taskId: 'sh_live', state: 'done', knownOnly: true, settledAt: at76 }],
      { thread: 'oc-session-other' },
      at76
    )
  ).toEqual([])
  const send = (sessionId: string, toolCallId: string, shellID: string, metadata = {}) =>
    routeAcpSessionEvent(
      { lane: rebuilt.lane, options: rebuilt.options },
      shellReceipt(sessionId, toolCallId, {
        status: 'completed',
        shellID,
        exit: 0,
        ...metadata
      }),
      at76
    )
  send(PROVIDER_SESSION, 'call_unknown', 'sh_unknown')
  send(PROVIDER_SESSION, 'call_other', 'sh_other')
  send(PROVIDER_SESSION, 'call_done_again', 'sh_done')
  send('oc-session-other', 'call_live_other_thread', 'sh_live')
  expect(await rebuilt.events.drained()).toEqual({ ok: true })
  expect(await taskRows(journal)).toEqual(before)

  send(PROVIDER_SESSION, 'call_live_exit', 'sh_live')
  expect(await rebuilt.events.drained()).toEqual({ ok: true })
  const after = await taskRows(journal)
  expect(after.map(({ block }) => `${block.taskId}:${block.state}`).sort()).toEqual([
    'sh_done:done',
    'sh_live:done',
    'sh_other:unverifiable'
  ])
  expect(after.find(({ block }) => block.taskId === 'sh_other')?.itemId).toBe(otherRow?.itemId)
  expect(after.find(({ block }) => block.taskId === 'sh_live')?.itemId).toBe(
    before.find(({ block }) => block.taskId === 'sh_live')?.itemId
  )
  expect(rebuilt.lane.translator.backgroundTasks.runningIds).toEqual([])
  rebuilt.events.close()
})
