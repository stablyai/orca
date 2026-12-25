import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { backgroundTaskJournalBody } from '../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { isBackgroundTaskBlock } from '../../../../shared/native-chat/native-chat-types'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import {
  providerKey,
  ProviderTimelineRows
} from '../../../native-chat/agent-session-timeline/provider-timeline-rows'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { acpLaunchSpecFor } from '../../launch/acp-launch-registry'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { routeAcpSessionEvent } from '../../timeline/acp-session-event-routing'
import { acpChildReconcileStaleWork } from '../acp-child-relay-open-work'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import { carryKeptAcpBackgroundWork } from './acp-kept-background-work'

const SESSION = 'chat'
const PROVIDER_SESSION = 'oc-session-1'
const SPEC = acpLaunchSpecFor('opencode2')!
const TURN_END = 1_800_000_000_000
const MIN = 60_000
const logger = createStructuredAgentSessionLogger()
const journals = createTrackedJournalOpener()
const roots: string[] = []
type TestJournal = Awaited<ReturnType<typeof savedShell>>

afterEach(async () => {
  vi.useRealTimers()
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function addTurn(journal: TestJournal, turnId: string, completedAt: number, open = false) {
  return journal.appendItem(
    { provider: 'legacy', agent: 'opencode2', sessionId: SESSION, recordId: `turn:${turnId}` },
    agentJournalTurnBody({
      turnId,
      startedAt: completedAt - MIN,
      ...(open ? { state: 'running' } : { state: 'completed', outcome: 'success', completedAt })
    }),
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE, observedAt: completedAt }
  )
}

/** A chat whose last turn ended with shell sh_1, launched two hours earlier, still running. */
async function savedShell() {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-kept-background-'))
  roots.push(stateDirectory)
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'ws',
      hostId: 'local',
      agent: 'opencode2',
      providerHandle: { transport: 'acp', agent: 'opencode2', nativeId: PROVIDER_SESSION }
    },
    stateDirectory,
    now: () => TURN_END
  })
  const { identity } = new ProviderTimelineRows({
    scheme: createLegacyProviderTimelineIdentityScheme({ agent: 'opencode2', sessionId: SESSION }),
    generation: '',
    namespace: PROVIDER_SESSION
  }).item('item', providerKey('background-task:sh_1'), PROVIDER_SESSION)
  const startedAt = TURN_END - 120 * MIN
  await journal.appendItem(
    identity,
    backgroundTaskJournalBody({
      type: 'background-task',
      taskId: 'sh_1',
      parentToolUseId: 'call_bg',
      kind: 'command',
      label: 'gh run watch',
      state: 'working',
      startedAt
    }),
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE, observedAt: startedAt }
  )
  await addTurn(journal, 'turn-1', TURN_END)
  return journal
}

/** Orca opens the kept agent's chat again, `minutes` after the first turn ended. */
async function reattach(journal: TestJournal, minutes: number, wakeTasks: readonly string[]) {
  const at = TURN_END + minutes * MIN
  vi.setSystemTime(at)
  const events = createDeferredStructuredAgentSessionEventSink({ sessionId: SESSION, logger })
  events.bind({ journal, fence: 1, publish: () => {} })
  const lane = new AcpStructuredLane({
    sink: providerTimelineSink(events.sink)!,
    sessionId: SESSION,
    agent: 'opencode2',
    agentName: 'OpenCode',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION,
    dialect: SPEC.dialect,
    logger,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    },
    now: () => at
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the fields the kept-work carry and the idle sweep read.
  const child = {
    sessionId: SESSION,
    ended: false,
    journalClosed: null,
    spec: SPEC,
    lane,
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
          group === 'wake-task' && !ended ? wakeTasks : []
      }
    }
  } as unknown as AcpStructuredChild
  await carryKeptAcpBackgroundWork(child, 'opencode2')
  const options = new AcpStructuredOptions(SPEC.dialect)
  return {
    expiresAt: (minute: number) => acpChildReconcileStaleWork(child, TURN_END + minute * MIN),
    receiveShell: (
      sessionId: string,
      minute: number,
      status: Record<string, unknown> = { status: 'completed', exit: 0 }
    ) =>
      routeAcpSessionEvent(
        { lane, options, spec: SPEC },
        {
          kind: 'known',
          notification: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_poll',
              status: 'completed',
              rawOutput: { metadata: { shellID: 'sh_1', ...status } }
            }
          }
        },
        TURN_END + minute * MIN
      ),
    running: () => lane.translator.backgroundTasks.runningIds,
    savedStates: async () => {
      expect(await events.drained()).toEqual({ ok: true })
      return (await readTestJournalItems(journal)).flatMap(({ itemId, body }) =>
        body.kind === 'message'
          ? body.blocks.filter(isBackgroundTaskBlock).map(({ state }) => ({ itemId, state }))
          : []
      )
    }
  }
}

it('counts a kept shell’s quiet hour from the last turn, not from each reattach', async () => {
  const journal = await savedShell()
  await reattach(journal, 30, ['sh_1'])
  const second = await reattach(journal, 45, ['sh_1'])
  expect(second.expiresAt(59)).toBe(false)

  await addTurn(journal, 'turn-2', TURN_END + 50 * MIN)
  const third = await reattach(journal, 70, ['sh_1'])
  expect(third.expiresAt(109)).toBe(false)
  expect(third.expiresAt(110)).toBe(true)
})

it('keeps a shell whose turn has been open for over an hour', async () => {
  const journal = await savedShell()
  await addTurn(journal, 'turn-2', TURN_END + MIN, true)
  expect((await reattach(journal, 90, ['sh_1'])).expiresAt(91)).toBe(false)
})

it('settles an expired shell’s own row when its exit arrives after another reattach', async () => {
  const journal = await savedShell()
  const expiring = await reattach(journal, 45, ['sh_1'])
  expect(expiring.expiresAt(60)).toBe(true)
  const [expired] = await expiring.savedStates()
  expect(expired?.state).toBe('unverifiable')

  // The relay no longer lists the shell as open work.
  const reopened = await reattach(journal, 75, [])
  reopened.receiveShell('oc-session-other', 76)
  expect(await reopened.savedStates()).toEqual([expired])
  reopened.receiveShell(PROVIDER_SESSION, 77)
  expect(await reopened.savedStates()).toEqual([{ itemId: expired?.itemId, state: 'done' }])
})

it('shows an expired shell as running again when a poll after another reattach says so', async () => {
  const journal = await savedShell()
  expect((await reattach(journal, 45, ['sh_1'])).expiresAt(60)).toBe(true)

  const reopened = await reattach(journal, 75, [])
  reopened.receiveShell(PROVIDER_SESSION, 76, { status: 'running' })
  expect(reopened.running()).toEqual(['sh_1'])
})
