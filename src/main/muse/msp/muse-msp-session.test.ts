// Wire-boundary tests exercising MuseMspSessionAdapter over a real stdio fake `muse serve` child.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionQuestionAnswer } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { parseAgentChildWorkWorkflow } from '#shared/agent-status/child-work/agent-status-child-work-workflow'
import { providerTimelineRequestRows } from '../../native-chat/agent-session-timeline/provider-timeline-writer-resolution'
import type { StructuredAgentSessionTransition } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { agentDrivesSession } from '../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  recordAgentSessionProviderHandle,
  reviseAgentSessionProviderResumePoint
} from '../../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { assertAdoptedConversationUnowned } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import { MUSE_MSP_AGENT } from '../muse-msp-agent-definition'
import {
  acquireAndOpen,
  compactFakeMuseSession,
  createFakeMuseHarness,
  createFakeMuseSessionRecord,
  FAKE_MUSE_SERVER_SCRIPT,
  IDENTITY,
  serializedTransitions,
  stubMspConnection,
  waitUntil
} from './muse-msp-test-harness'
import { StdioMspConnection, type MspRequestOptions } from './msp-connection'
import { MspConnectionClosedError, MspTimeoutError } from './msp-protocol'
import { MuseMspSessionAdapter } from './msp-session-adapter'
import { buildMspTurnInputParts, buildMuseSessionOptionsSnapshot } from './msp-session-dispatch'

function findRequestRowItemId(
  transitions: readonly StructuredAgentSessionTransition[],
  kind: 'approval' | 'question',
  matchText?: string
): string | null {
  for (let i = transitions.length - 1; i >= 0; i -= 1) {
    const t = transitions[i]
    for (const step of t?.steps ?? []) {
      if (step.kind !== 'item' || step.resolution.kind !== 'request-open') {
        continue
      }
      const { body, request } = step.resolution
      if (body.kind !== kind) {
        continue
      }
      const text = body.kind === 'approval' ? body.title : body.question
      if (!matchText || text.includes(matchText)) {
        return providerTimelineRequestRows(request, () => null).next.itemId
      }
    }
  }
  return null
}

describe('MuseMspSessionAdapter over real stdio MSP JSON-RPC', () => {
  it('delivers developerPrompt + sessionMcp, filters contributor models, streams diffs/plans/context/quota, and resumes legacy acp/muse handles', async () => {
    const h = createFakeMuseHarness('core')
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 1,
        spawnToken: 'spawn-1',
        permissionMode: 'ask',
        events: h.events
      })
      expect(acq.process.pid).toBeGreaterThan(0)

      const opened = await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(opened.newConversation).toBe(true)
      expect(opened.link?.handle).toMatchObject({
        transport: 'muse-msp',
        agent: 'muse',
        nativeId: 'muse-s1',
        resumeCursor: 'cur-1'
      })
      expect(opened.catalogListing?.models.map((m) => m.id)).toEqual(['muse-opus'])
      expect(opened.catalogListing?.models[0]?.efforts.map((e) => e.value)).toEqual([
        'low',
        'medium',
        'high'
      ])
      const liveOptions = await h.adapter.readOptions!({
        sessionId: IDENTITY.sessionId,
        fence: 1
      })
      expect(liveOptions.models).toEqual(opened.catalogListing?.models)
      expect(
        buildMuseSessionOptionsSnapshot({
          model: 'muse-variants',
          effort: 'high',
          entries: [
            {
              modelId: 'muse-variants',
              displayLabel: 'Muse Variants',
              description: '  Variant fallback  ',
              variants: ['low', 'xhigh']
            },
            {
              modelId: 'muse-plain',
              displayLabel: 'Muse Plain'
            }
          ]
        }).models
      ).toEqual([
        {
          id: 'muse-variants',
          label: 'Muse Variants',
          description: 'Variant fallback',
          isDefault: false,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'xhigh', label: 'Extra high' }
          ]
        },
        {
          id: 'muse-plain',
          label: 'Muse Plain',
          isDefault: false,
          efforts: [],
          effortsKnown: false
        }
      ])

      await waitUntil(() =>
        serializedTransitions(h.transitions).includes('Bot standing instructions')
      )
      const cfgDump = serializedTransitions(h.transitions)
      expect(cfgDump).toContain('Bot standing instructions')
      expect(cfgDump).toContain('orca-bot')
      // UUIDv7 version nibble check on minted commandId.
      expect(cfgDump).toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i
      )

      const dispatched = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix a.ts' }] }
      })
      expect(dispatched.state).toBe('accepted')

      await waitUntil(
        () =>
          serializedTransitions(h.transitions).includes('All done.') &&
          serializedTransitions(h.transitions).includes('+++ b/src/a.ts') &&
          serializedTransitions(h.transitions).includes('update_steps') &&
          h.resumePoints.length > 0,
        3_000,
        () => {
          const s = serializedTransitions(h.transitions)
          return JSON.stringify({
            hasDone: s.includes('All done.'),
            hasDiff: s.includes('+++ b/src/a.ts'),
            hasPlan: s.includes('update_steps'),
            resumePoints: h.resumePoints.length,
            tail: s.slice(-600)
          })
        }
      )
      const dump = serializedTransitions(h.transitions)
      expect(dump).toContain('"kind":"diff"')
      expect(dump).toContain('"path":"src/a.ts"')
      expect(dump).toContain('"inputTokens":4200')
      expect(dump).toContain('Patch file')

      // Typed quota failure -> usageLimitReached status row.
      await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-2',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'quota' }] }
      })
      await waitUntil(() => serializedTransitions(h.transitions).includes('usageLimitReached'))

      // Legacy acp/muse handle compatibility.
      const legacyCompatible = agentDrivesSession(
        { definition: () => MUSE_MSP_AGENT },
        {
          provider: 'muse',
          accountHome: { variable: 'XDG_DATA_HOME', path: '/home/user/.local/share' },
          providerHandleChain: [
            {
              linkId: 'old-1',
              handle: { transport: 'acp', agent: 'muse', nativeId: 'muse-s1' },
              origin: 'created',
              mintedAtFence: 1,
              observedAt: 1
            }
          ]
        }
      )
      expect(legacyCompatible).toBe(true)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('disarms userInput auto-resolution with userInput/engaged, answers single+multi-select questions, and cancels on dismiss', async () => {
    const h = createFakeMuseHarness('questions')
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 1,
        spawnToken: 'spawn-q',
        permissionMode: 'ask',
        events: h.events
      })
      await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-q1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Ask me' }] }
      })

      await waitUntil(
        () =>
          findRequestRowItemId(h.transitions, 'question', 'Which DB?') !== null &&
          serializedTransitions(h.transitions).includes('engaged:ui-1')
      )
      const q1ItemId = findRequestRowItemId(h.transitions, 'question', 'Which DB?')!

      // A failed interrupt or an interrupt of another turn must not withdraw turn-1's pending prompt.
      const failedInterrupt = await h.adapter.interruptTurn!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        turnId: 'turn-fail-both'
      })
      expect(failedInterrupt).toEqual({ cancelled: false, refusal: {} })
      const otherTurnInterrupt = await h.adapter.interruptTurn!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        turnId: 'turn-other'
      })
      expect(otherTurnInterrupt).toEqual({ cancelled: true, turnId: 'turn-other' })

      const dbAnswer = { questionId: 'db', optionIds: ['o1'] }
      const featuresAnswer = {
        questionId: 'features',
        optionIds: ['o1', 'o2'],
        other: 'with OAuth'
      }
      const answerQ1 = (
        answers: AgentSessionQuestionAnswer[],
        commit: () => Promise<void>,
        fence = 1
      ) =>
        h.adapter.answerPrompt({
          sessionId: IDENTITY.sessionId,
          fence,
          itemId: q1ItemId,
          kind: 'question',
          response: { kind: 'answers', answers },
          commit
        })
      const mustNotCommit = () => Promise.reject(new Error('commit must not run'))
      // Untyped, these read as an unconfirmed delivery although Muse was sent nothing.
      for (const answers of [
        [{ questionId: 'db', optionIds: [], other: 'x'.repeat(501) }, featuresAnswer],
        [dbAnswer, { questionId: 'features', optionIds: ['o1', 'o2', 'o3'] }]
      ]) {
        await expect(answerQ1(answers, mustNotCommit)).rejects.toBeInstanceOf(
          AgentSessionPromptAnswerRejectedError
        )
      }
      await expect(answerQ1([dbAnswer, featuresAnswer], mustNotCommit, 2)).rejects.toBeInstanceOf(
        AgentSessionPromptUnavailableError
      )
      await answerQ1([dbAnswer, featuresAnswer], () =>
        expect(answerQ1([dbAnswer, featuresAnswer], mustNotCommit)).rejects.toBeInstanceOf(
          AgentSessionPromptUnavailableError
        )
      )

      await waitUntil(
        () =>
          serializedTransitions(h.transitions).includes('Postgres') &&
          findRequestRowItemId(h.transitions, 'question', 'Proceed?') !== null
      )
      const dump = serializedTransitions(h.transitions)
      expect(dump).toContain('\\"selectedLabel\\":\\"Postgres\\"')
      expect(dump).toContain('\\"selectedLabels\\":[\\"Auth\\",\\"Search\\"]')
      expect(dump).toContain('\\"note\\":\\"with OAuth\\"')

      const q2ItemId = findRequestRowItemId(h.transitions, 'question', 'Proceed?')!
      await h.adapter.dismissPrompt!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        itemId: q2ItemId,
        answer: true,
        commit: async () => {}
      })
      await waitUntil(() => serializedTransitions(h.transitions).includes('cancelled:ui-2'))
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('handles multi-stage approval/request, subagentOrigin linkage, -32053 stale requirement retry, and declineFeedback', async () => {
    const h = createFakeMuseHarness('approvals')
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 1,
        spawnToken: 'spawn-a',
        permissionMode: 'ask',
        events: h.events
      })
      await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-a1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Deploy' }] }
      })

      await waitUntil(
        () => findRequestRowItemId(h.transitions, 'approval', 'Stage 1 of 2') !== null
      )
      expect(serializedTransitions(h.transitions)).toContain('sub-child-1')
      const stage1Id = findRequestRowItemId(h.transitions, 'approval', 'Stage 1 of 2')!

      // First decide hits -32053 stale requirement and retries transparently with tok-fresh.
      await h.adapter.answerPrompt({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        itemId: stage1Id,
        kind: 'approval',
        response: { kind: 'option', optionId: 'allow_once' },
        commit: async () => {}
      })

      await waitUntil(
        () => findRequestRowItemId(h.transitions, 'approval', 'Stage 2 of 2') !== null
      )
      const stage2Id = findRequestRowItemId(h.transitions, 'approval', 'Stage 2 of 2')!

      await h.adapter.answerPrompt({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        itemId: stage2Id,
        kind: 'approval',
        response: { kind: 'option', optionId: 'deny', feedback: 'Not ready to publish' },
        commit: async () => {}
      })

      await waitUntil(() =>
        serializedTransitions(h.transitions).includes('decided:deny:Not ready to publish')
      )
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('streams live subagents + nested subagents via view/subscribe and stops subagents, workflows, and background tasks', async () => {
    const h = createFakeMuseHarness('subagents')
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 1,
        spawnToken: 'spawn-s',
        permissionMode: 'ask',
        events: h.events
      })
      await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-s1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Spawn agents' }] }
      })

      await waitUntil(
        () =>
          serializedTransitions(h.transitions).includes('Child reply') &&
          h.childWork.some((e) => e.type === 'live' && e.child.handle.id === 'sub-nested-2') &&
          h.childWork.some((e) => e.type === 'operation' && e.childId === 'sub-1')
      )
      const nestedLive = h.childWork.find(
        (e) => e.type === 'live' && e.child.handle.id === 'sub-nested-2'
      )
      expect(nestedLive?.type === 'live' && nestedLive.child.ownerId).toBe('sub-1')
      expect(serializedTransitions(h.transitions)).toContain('"agentId":"sub-1"')

      const workflowLives = h.childWork.filter(
        (e) => e.type === 'live' && e.child.kind === 'workflow'
      )
      expect(workflowLives.map((e) => (e.type === 'live' ? e.child.handle.id : ''))).toEqual([
        'workflow:wf-1',
        'workflow:wf:colon:2'
      ])
      const wf1Live = workflowLives[0]
      expect(wf1Live?.type === 'live' && wf1Live.child.stoppable).toBe(true)
      expect(
        wf1Live?.type === 'live' && parseAgentChildWorkWorkflow(wf1Live.child.workflow)
      ).toMatchObject({
        phases: [{ index: 0, title: 'Checks', total: 2, done: 0, failed: 0, queued: 0 }],
        agents: [
          { index: 0, label: 'Lint', phaseIndex: 0, state: 'running' },
          { index: 1, label: 'Test', phaseIndex: 0, state: 'running' }
        ]
      })

      // A per-step handle must never cancel the whole workflow run.
      const perStepStop = await h.adapter.stopBackgroundTasks!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        taskIds: ['workflow:wf-1:step-a:1']
      })
      expect(perStepStop.cancelled).toBe(false)

      const stopped = await h.adapter.stopBackgroundTasks!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        taskIds: ['sub-1', 'workflow:wf-1', 'workflow:wf:colon:2', 'bg-item-1']
      })
      expect(stopped.cancelled).toBe(true)
      await waitUntil(
        () =>
          serializedTransitions(h.transitions).includes('subagent/stop:sub-1') &&
          serializedTransitions(h.transitions).includes('workflow/cancel:wf-1') &&
          serializedTransitions(h.transitions).includes('workflow/cancel:wf:colon:2') &&
          serializedTransitions(h.transitions).includes('task/stop:bg-item-1')
      )
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('supports mid-turn steer + fallback, compact, thread goals, manageMcp, session/fork, and sessionless generateText', async () => {
    const h = createFakeMuseHarness('controls')
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 1,
        spawnToken: 'spawn-c',
        permissionMode: 'ask',
        events: h.events
      })
      await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-c1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Long task' }] }
      })

      // The turn is live once its start notice arrives, which can come after the reply to the send.
      await waitUntil(() => h.adapter.liveTurnId(IDENTITY.sessionId) === 'p:muse-s1:turn-1')

      // Mid-turn steer against live turn-1 (using Orca's journal turn ID).
      const steered = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-c2',
        liveTurnId: h.adapter.liveTurnId(IDENTITY.sessionId)!,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Focus on tests' }] }
      })
      expect(steered.state).toBe('accepted')
      if (steered.state === 'accepted') {
        expect(steered.answeredInTurn?.via).toBe('steer')
      }

      // Ordinary send whose opportunistic steer is rejected with -32030 falls back cleanly to turn/start.
      const fallback = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-c3',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'fallback-steer' }] }
      })
      expect(fallback.state).toBe('accepted')

      // Wait for fallback turn to finish so the timeline is idle before compaction.
      await waitUntil(() => h.adapter.liveTurnId(IDENTITY.sessionId) === null)

      // Compaction must settle the host's command turn so later work is not blocked.
      expect((await compactFakeMuseSession(h.adapter, 'compact-1')).state).toBe('accepted')
      expect(h.adapter.liveTurnId(IDENTITY.sessionId)).toBeNull()
      expect(h.adapter.holdsDispatch(IDENTITY.sessionId)).toBe(false)
      const endStep = h.transitions.at(-1)?.steps.find((step) => step.kind === 'settlement')
      expect(endStep?.resolution).toMatchObject({
        scope: { turnItemId: 'orca:command-turn%3Acm-compact-1' },
        ending: { turns: [{ provider: 'orca', clientMessageId: 'command-turn:cm-compact-1' }] }
      })
      expect((await compactFakeMuseSession(h.adapter, 'compact-2')).state).toBe('accepted')

      // Only a connection lost after the write is unknown; a live Muse's failures report rejected.
      let onCompact = (_onWrite?: () => void): void => {}
      let startMuseTurn = (): void => {}
      let closed = false
      const opened = { session: { sessionId: 's1', approvalMode: 'onRequest' }, viewCursor: '1' }
      const command = async (method: string, _params: unknown, options?: MspRequestOptions) => {
        if (method === 'session/compact') {
          onCompact(options?.onWrite)
        }
        return { commandId: method, result: method === 'session/start' ? opened : {} }
      }
      const stub = createFakeMuseHarness('controls', {}, (_launch, { onNotification }) => {
        startMuseTurn = () =>
          onNotification?.('turn/started', { sessionId: 's1', turnId: 'muse-turn' })
        const connection = stubMspConnection({
          pid: 1,
          command: vi.fn().mockImplementation(command)
        })
        return Object.defineProperty(connection, 'closed', { get: () => closed })
      })
      const failCompact = (error: Error, written: boolean, lost: boolean) => {
        closed = lost
        onCompact = (onWrite) => {
          if (written) {
            onWrite?.()
          }
          throw error
        }
        return compactFakeMuseSession(stub.adapter, `${error.name}-${written}`)
      }
      try {
        await acquireAndOpen(stub)
        const timeout = new MspTimeoutError('session/compact', 60_000)
        expect((await failCompact(timeout, true, false)).state).toBe('rejected')
        const drop = new MspConnectionClosedError()
        expect((await failCompact(drop, false, true)).state).toBe('rejected')
        await expect(failCompact(drop, true, true)).rejects.toBe(drop)
        expect(stub.adapter.liveTurnId(IDENTITY.sessionId)).toBeNull()
        // A turn Muse starts before the compact reply must stay open.
        onCompact = () => startMuseTurn()
        expect((await compactFakeMuseSession(stub.adapter, 'raced')).state).toBe('accepted')
        expect(stub.adapter.liveTurnId(IDENTITY.sessionId)).toBe('p:s1:muse-turn')
      } finally {
        await stub.adapter.closeAll()
      }

      // Thread goal lifecycle: replacing a goal must not clear the previous goal first.
      const goalSet = await h.adapter.changeThreadGoal!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        change: { kind: 'set', objective: 'Ship MSP' },
        replacesGoal: false
      })
      expect(goalSet.ok).toBe(true)
      await waitUntil(() => serializedTransitions(h.transitions).includes('Goal: Ship MSP'))

      const goalRejected = await h.adapter.changeThreadGoal!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        change: { kind: 'set', objective: 'REJECT_ME' },
        replacesGoal: true
      })
      expect(goalRejected).toEqual({ ok: false, rejected: 'Goal rejected' })
      expect(serializedTransitions(h.transitions)).not.toContain('goal/clear')

      // Turn interrupt failure must report cancelled: false; fallback turn/cancel reports true.
      const failedInterrupt = await h.adapter.interruptTurn!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        turnId: 'turn-fail-both'
      })
      expect(failedInterrupt.cancelled).toBe(false)
      const fallbackCancel = await h.adapter.interruptTurn!({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        turnId: 'turn-cancel-fallback'
      })
      expect(fallbackCancel).toEqual({ cancelled: true, turnId: 'turn-cancel-fallback' })

      // Large (> 6 MiB raw / > 8 MiB base64) image dispatches over stdio without hitting write queue capacity,
      // while combined image bytes above AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES (64 MiB) are rejected.
      const imgDir = mkdtempSync(join(tmpdir(), 'muse-msp-img-'))
      try {
        const imgPath = join(imgDir, 'big.png')
        writeFileSync(imgPath, Buffer.alloc(7 * 1024 * 1024, 0x41))
        const bigImageResult = await h.adapter.dispatch({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId: 'cm-img-1',
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'image-ref', path: imgPath }]
          }
        })
        expect(bigImageResult.state).toBe('accepted')

        await expect(
          buildMspTurnInputParts({
            kind: 'message',
            role: 'user',
            blocks: Array.from({ length: 10 }, () => ({
              type: 'image-ref' as const,
              path: imgPath
            }))
          })
        ).rejects.toThrow(/total size/i)

        const mislabeledPath = join(imgDir, 'mislabeled.png')
        writeFileSync(
          mislabeledPath,
          Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
        )
        const mislabeledParts = await buildMspTurnInputParts({
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: mislabeledPath }]
        })
        expect(mislabeledParts[0]).toMatchObject({ type: 'image', mediaType: 'image/jpeg' })
      } finally {
        rmSync(imgDir, { recursive: true, force: true })
      }

      // MCP inventory.
      const mcp = await h.adapter.manageMcp!(createFakeMuseSessionRecord(IDENTITY.sessionId), {
        action: 'status'
      })
      expect(mcp.status).toBe('ok')
      if (mcp.status === 'ok') {
        expect(mcp.servers[0]).toMatchObject({ name: 'orca-bot', status: 'connected' })
      }

      // Session fork with cutPoint on live connection, and durable serve (no --no-session-log) when idle.
      const forked = await h.adapter.copyConversation!({
        identity: IDENTITY,
        providerSessionId: 'muse-s1',
        accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' },
        checkpoint: { selectedItemId: 'm1', settled: true, turnId: 'turn-1' }
      })
      expect(forked).toEqual({
        agent: 'muse',
        sessionId: 'muse-fork-1',
        resumeCursor: 'cur-fork-1'
      })

      const idleLaunches: string[][] = []
      const textAdapter = new MuseMspSessionAdapter({
        resolveLaunch: async () => h.launch,
        resolveEnvironment: async () => h.launch.env,
        openConnection: (launch, handlers) => {
          idleLaunches.push([...launch.args])
          return new StdioMspConnection(
            {
              command: process.execPath,
              args: ['-e', FAKE_MUSE_SERVER_SCRIPT],
              cwd: process.cwd(),
              env: h.launch.env
            },
            handlers
          )
        },
        onLifecycle: () => {},
        logger: { warn: () => {}, error: () => {} }
      })
      const idleForked = await textAdapter.copyConversation!({
        identity: IDENTITY,
        providerSessionId: 'muse-s1',
        accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' }
      })
      expect(idleForked.sessionId).toBe('muse-fork-1')
      expect(idleLaunches.at(-1)).not.toContain('--no-session-log')

      const request = vi.spyOn(StdioMspConnection.prototype, 'request')
      const generated = await textAdapter.generateText!({
        agent: 'muse',
        prompt: 'Title this chat',
        accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' }
      })
      expect(generated).toBe('Muse native chat title')
      // The chat's account may change while the connection opens.
      const asked = vi.fn(() => false).mockReturnValueOnce(true)
      const stale = await textAdapter.generateText!({
        agent: 'muse',
        prompt: 'Title this chat',
        accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' },
        shouldExecute: asked
      })
      expect(stale).toBeNull()
      expect(request.mock.calls.filter(([method]) => method === 'model/complete')).toHaveLength(1)
      request.mockRestore()
      expect(idleLaunches.at(-1)).toContain('--no-session-log')
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('resumes a legacy acp/muse record over muse-msp, refuses duplicate adoption, and replaces a missing legacy session', async () => {
    const legacyLink = {
      linkId: 'acp-old-1',
      handle: { transport: 'acp', agent: 'muse' as const, nativeId: 'muse-s1' },
      origin: 'created' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const legacyRecord = {
      ...createFakeMuseSessionRecord(IDENTITY.sessionId),
      providerHandleChain: [legacyLink],
      lease: {
        ...createFakeMuseSessionRecord(IDENTITY.sessionId).lease,
        runtimeFence: 2,
        provenHandleLinkId: legacyLink.linkId
      }
    }

    // Concurrent muse-msp adoption must not claim a UUID still held by an un-migrated acp/muse chat.
    expect(() =>
      assertAdoptedConversationUnowned(
        {
          records: new Map([[legacyRecord.sessionId, legacyRecord]]),
          operations: new Map(),
          retiredClaimKeys: [],
          unreadableRecords: new Map(),
          sessionTabs: null
        },
        {
          sessionId: 'orca-muse-adopt-2',
          location: legacyRecord.location,
          provider: 'muse',
          accountHome: legacyRecord.accountHome,
          adoptedHandleLink: {
            linkId: 'muse-msp-adopt-1',
            handle: { transport: 'muse-msp', agent: 'muse', nativeId: 'muse-s1' },
            origin: 'adopted',
            mintedAtFence: 1,
            observedAt: 150
          },
          expectedFence: null,
          spawnToken: 'spawn-adopt',
          claimKeyId: 'k2',
          handoffOperationId: null,
          probe: { outcome: 'pid-absent' },
          operation: { callerKey: 'c1', operationId: 'op-1', fingerprint: 'fp-1' },
          now: 150
        }
      )
    ).toThrow(/agent_session_conflict/)

    const h = createFakeMuseHarness('core', {
      previous: legacyLink,
      resumeSessionId: legacyLink.handle.nativeId,
      resumeCursor: null
    })
    try {
      const acq = await h.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-legacy',
        permissionMode: 'ask',
        events: h.events
      })
      const opened = await h.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(opened.newConversation).toBe(false)
      expect(opened.link?.origin).toBe('resumed')
      expect(opened.link?.handle).toMatchObject({
        transport: 'muse-msp',
        agent: 'muse',
        nativeId: 'muse-s1',
        resumeCursor: 'cur-resumed-1'
      })

      const recorded = recordAgentSessionProviderHandle({
        record: legacyRecord,
        fence: 2,
        link: opened.link!,
        now: 200
      })
      expect(recorded.providerHandleChain).toHaveLength(2)

      const revised = reviseAgentSessionProviderResumePoint({
        record: recorded,
        fence: 2,
        handle: { ...opened.link!.handle, resumeCursor: 'cur-resumed-4' },
        now: 300
      })
      const roundTripped = decodePersistedAgentSessionRecord(
        JSON.parse(JSON.stringify(encodeAgentSessionRecord(revised)))
      )
      expect(roundTripped.record.providerHandleChain.at(-1)?.handle.resumeCursor).toBe(
        'cur-resumed-4'
      )
    } finally {
      await h.adapter.closeAll()
    }

    // Legacy session missing on disk falls back to session/start with replacement provenance.
    const missingLink = {
      linkId: 'acp-missing-1',
      handle: { transport: 'acp', agent: 'muse' as const, nativeId: 'muse-missing' },
      origin: 'created' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const missingRecord = {
      ...legacyRecord,
      providerHandleChain: [missingLink],
      lease: { ...legacyRecord.lease, provenHandleLinkId: missingLink.linkId }
    }
    const fallback = createFakeMuseHarness('core', {
      previous: missingLink,
      resumeSessionId: missingLink.handle.nativeId,
      resumeCursor: null,
      env: {
        ...h.launch.env,
        FAKE_MUSE_START_SESSION_ID: 'muse-fresh-2'
      }
    })
    try {
      const acq = await fallback.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-fallback',
        permissionMode: 'ask',
        events: fallback.events
      })
      const opened = await fallback.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(opened.newConversation).toBe(true)
      expect(opened.link?.origin).toBe('created')
      expect(opened.link?.replaces?.reason).toBe('restore-failed')
      const replaced = recordAgentSessionProviderHandle({
        record: missingRecord,
        fence: 2,
        link: opened.link!,
        now: 250
      })
      expect(replaced.providerHandleChain.at(-1)?.handle.nativeId).toBe('muse-fresh-2')
    } finally {
      await fallback.adapter.closeAll()
    }
  })
})
