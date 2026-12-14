import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionTransitionStep } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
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
import { acpChildReconcileStaleWork } from '../acp-child-relay-open-work'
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

function addTurn(
  journal: Awaited<ReturnType<typeof openJournal>>,
  turnId: string,
  from: number,
  to: number
) {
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
  const rows = new ProviderTimelineRows({
    scheme: createLegacyProviderTimelineIdentityScheme({
      agent: 'opencode2',
      sessionId: SESSION
    }),
    generation: '',
    namespace: PROVIDER_SESSION
  })
  const { identity } = rows.item(
    'item',
    providerKey(`background-task:${saved.taskId}`),
    PROVIDER_SESSION
  )
  await journal.appendItem(
    identity,
    backgroundTaskJournalBody({ ...saved, startedAt: T0 - 120 * MIN }),
    {
      fence: 1,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      observedAt: T0
    }
  )
  await addTurn(journal, 'turn-1', T0, TURN_END)
  return { journal, row: { ...saved, startedAt: T0 - 120 * MIN } }
}

function child(
  laneInstance: AcpStructuredLane,
  journal: Awaited<ReturnType<typeof openJournal>>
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
      kept: { openWork: (group: string) => (group === 'wake-task' ? ['sh_1'] : []) },
      exited: false,
      closed: false
    }
  } as unknown as AcpStructuredChild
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
