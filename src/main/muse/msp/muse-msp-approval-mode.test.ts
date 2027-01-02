import { commitInputDecision } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
// A Muse chat must never run with more access than the person chose in Orca.

import { describe, expect, it } from 'vitest'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { MspTimeoutError } from './msp-protocol'
import { dispatchMuseMspTurn } from './msp-session-dispatch'
import { MuseMspSessionApprovalMode } from './msp-session-approval-mode'
import { MuseMspSubagents } from './msp-subagents'
import { MuseMspTimeline } from './msp-timeline'
import { MuseMspPrompts } from './msp-prompts'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import {
  acquireAndOpen,
  approvalModesSet,
  createFakeMuseHarness,
  FULL_ACCESS_LAUNCH,
  IDENTITY,
  serializedTransitions,
  stubMspConnection,
  waitUntil
} from './muse-msp-test-harness'

describe('Muse approval mode over real stdio MSP JSON-RPC', () => {
  it.each(['allowAll', 'promptUnmatched', 'denyUnmatched', 'someFutureMode', 'none'])(
    'sets Ask before the first turn when Muse resumes a chat reporting %s',
    async (reported) => {
      const h = createFakeMuseHarness(`resumed-${reported}`, { resumeSessionId: 'muse-s1' })
      try {
        await acquireAndOpen(h)
        expect(h.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('ask')
        expect(approvalModesSet(h.transitions)).toEqual(['onRequest'])
      } finally {
        await h.adapter.closeAll()
      }
    }
  )

  it('applies a pick made while the chat starts, without first sending the wider launch mode', async () => {
    const h = createFakeMuseHarness('resumed-promptUnmatched', {
      ...FULL_ACCESS_LAUNCH,
      resumeSessionId: 'muse-s1'
    })
    try {
      await acquireAndOpen(h, () => 'ask')
      expect(approvalModesSet(h.transitions)).toEqual(['onRequest'])
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('reads the pick again after each change while a new chat starts', async () => {
    const h = createFakeMuseHarness('core', FULL_ACCESS_LAUNCH)
    try {
      await acquireAndOpen(h, () => (approvalModesSet(h.transitions).length === 0 ? 'auto' : 'ask'))
      expect(approvalModesSet(h.transitions)).toEqual(['promptUnmatched', 'onRequest'])
      expect(h.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('ask')
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('keeps a judge-off process on Ask when a wider pick needs a restart', async () => {
    const h = createFakeMuseHarness('resumed-allowAll', { resumeSessionId: 'muse-s1' })
    try {
      await acquireAndOpen(h, () => 'full-access')
      expect(approvalModesSet(h.transitions)).toEqual(['onRequest'])
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('fails the start, and sends no turn, when Muse refuses the chosen mode', async () => {
    const h = createFakeMuseHarness('refuses-mode-changes', FULL_ACCESS_LAUNCH)
    try {
      await expect(acquireAndOpen(h, () => 'ask')).rejects.toThrow('Mode change refused')
    } finally {
      await h.adapter.closeAll()
    }

    const live = createFakeMuseHarness('refuses-mode-changes', FULL_ACCESS_LAUNCH)
    try {
      await acquireAndOpen(live)
      const { sessionId } = IDENTITY
      const pick = (mode: 'ask' | 'full-access') =>
        void live.adapter.applyPermissionMode({ sessionId, fence: 1, mode }).catch(() => {})
      const send = (clientMessageId: string) =>
        live.adapter.dispatch({
          sessionId,
          clientMessageId,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
          fence: 1
        })
      const refused = { reason: 'permission', outcome: undefined }
      // The message waits for the first pick when the newer one arrives.
      pick('full-access')
      const waiting = expect(send('newer-pick-refused')).rejects.toMatchObject(refused)
      await waitUntil(() => approvalModesSet(live.transitions).includes('allowAll'))
      pick('ask')
      await waiting
      await expect(send('after-refused-mode')).rejects.toMatchObject(refused)
      expect(live.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await live.adapter.closeAll()
    }
  })

  it('rejects a mismatched resumed session id before sending session/setApprovalMode', async () => {
    const h = createFakeMuseHarness('resumed-wrong-session', { resumeSessionId: 'muse-s1' })
    try {
      await expect(acquireAndOpen(h)).rejects.toThrow(/different session id/i)
      expect(approvalModesSet(h.transitions)).toEqual([])
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('rejects open when Muse returns a clamped effectiveMode on session/setApprovalMode', async () => {
    const env: Record<string, string> = {
      FAKE_MUSE_SCENARIO: 'resumed-allowAll',
      FAKE_MUSE_SET_APPROVAL_EFFECTIVE_MODE: 'allowAll'
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) {
        env[key] = value
      }
    }
    const h = createFakeMuseHarness('resumed-allowAll', {
      resumeSessionId: 'muse-s1',
      env
    })
    try {
      await expect(acquireAndOpen(h)).rejects.toThrow(/approval mode/i)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('aborts approval wait on dispatch cancellation and releases heldSends without cancelling the update', async () => {
    const h = createFakeMuseHarness('refuses-mode-changes', FULL_ACCESS_LAUNCH)
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      const heldUpdate = h.adapter.applyPermissionMode({
        sessionId,
        fence: 1,
        mode: 'full-access'
      })
      await waitUntil(() => approvalModesSet(h.transitions).includes('allowAll'))
      const ac = new AbortController()
      const waiting = h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'aborted-during-wait',
        signal: ac.signal,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
      })
      await waitUntil(() => h.adapter.heldSends(sessionId)?.has('aborted-during-wait') === true)
      ac.abort()
      await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
      expect(h.adapter.heldSends(sessionId)?.has('aborted-during-wait')).toBe(false)
      // Release the held allowAll reply via refreshCommands (skill/list); allowAll resolves cleanly.
      await h.adapter.refreshCommands(sessionId)
      await expect(heldUpdate).resolves.toBeUndefined()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('restores Muse’s initial mode when switching back to own after an intervening startup override', async () => {
    const own = createFakeMuseHarness('resumed-promptUnmatched', {
      permissionMode: 'own',
      approvalMode: undefined,
      disableApprovalJudge: false,
      resumeSessionId: 'muse-s1'
    })
    try {
      await acquireAndOpen(own, () =>
        approvalModesSet(own.transitions).length === 0 ? 'full-access' : 'own'
      )
      expect(approvalModesSet(own.transitions)).toEqual(['allowAll', 'promptUnmatched'])
      expect(own.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('own')
      expect(own.adapter.permissionModeRequiresAcquisition(IDENTITY.sessionId, 'own')).toBe(false)
    } finally {
      await own.adapter.closeAll()
    }

    // Launching with an override and picking own mid-start must not falsely report running 'own'.
    const overridden = createFakeMuseHarness('resumed-promptUnmatched', {
      ...FULL_ACCESS_LAUNCH,
      resumeSessionId: 'muse-s1'
    })
    try {
      await acquireAndOpen(overridden, () =>
        approvalModesSet(overridden.transitions).length === 0 ? 'full-access' : 'own'
      )
      expect(approvalModesSet(overridden.transitions)).toEqual(['allowAll', 'promptUnmatched'])
      expect(overridden.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('auto')
      expect(overridden.adapter.permissionModeRequiresAcquisition(IDENTITY.sessionId, 'own')).toBe(
        true
      )
    } finally {
      await overridden.adapter.closeAll()
    }
  })

  it('never sends a wider mode to a judge-off Ask process and forces replacement before turn/start', async () => {
    const h = createFakeMuseHarness('core')
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      expect(h.adapter.runningPermissionMode(sessionId)).toBe('ask')
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'full-access')).toBe(true)
      await h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'full-access' })
      await h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      expect(approvalModesSet(h.transitions)).toEqual([])
      expect(h.adapter.runningPermissionMode(sessionId)).toBe('ask')
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'ask-process-wider-pick',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
        })
      ).rejects.toMatchObject({ reason: 'permission', outcome: undefined })
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('never sends Ask to a non-Ask process live, and reacquires on Own without losing an earlier refusal', async () => {
    const h = createFakeMuseHarness('refuses-mode-changes', FULL_ACCESS_LAUNCH)
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      // Non-Ask process refuses live Ask without writing onRequest to the wire.
      await h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'ask' })
      expect(approvalModesSet(h.transitions)).toEqual([])
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'ask')).toBe(true)

      // Switching to Auto is refused by Muse; switching to Own afterward must not clear the refusal.
      await expect(
        h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      ).rejects.toThrow('Mode change refused')
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'own')).toBe(true)
      await h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'own' })
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'own')).toBe(true)
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'full-access')).toBe(true)
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'own-after-refusal',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
        })
      ).rejects.toMatchObject({ reason: 'permission', outcome: undefined })
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('serializes a newer refused change behind an in-flight change and never lets the superseded change mask the refusal', async () => {
    const h = createFakeMuseHarness('refuses-mode-changes', FULL_ACCESS_LAUNCH)
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      const first = h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'full-access' })
      await waitUntil(() => approvalModesSet(h.transitions).includes('allowAll'))
      const second = h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      // Unblock the held first reply via skill/list; only then does the serialized second RPC run and fail.
      await h.adapter.refreshCommands(sessionId)
      await expect(first).resolves.toBeUndefined()
      await expect(second).rejects.toThrow('Mode change refused')
      expect(serializedTransitions(h.transitions)).not.toContain('approval-overlap:')
      expect(h.adapter.runningPermissionMode(sessionId)).toBeUndefined()
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'full-access')).toBe(true)
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'after-serialized-refusal',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
        })
      ).rejects.toMatchObject({ reason: 'permission', outcome: undefined })
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('re-checks saved permission choice after awaits before sending turn/start', async () => {
    let saved: 'auto' | 'ask' = 'auto'
    const h = createFakeMuseHarness('core', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false
    })
    try {
      await acquireAndOpen(h, () => saved)
      const { sessionId } = IDENTITY
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'changed-during-before-dispatch',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
          beforeDispatch: async () => {
            saved = 'ask'
          }
        })
      ).rejects.toMatchObject({ reason: 'permission', outcome: undefined })
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it.each([
    ['empty object', {}],
    ['ok-only', { ok: true }],
    ['mode-only without effectiveMode', { mode: 'onRequest' }],
    ['accepted-only', { status: 'accepted' }],
    [
      'accepted without applyOutcome completed',
      { status: 'accepted', effectiveMode: { mode: 'onRequest' } }
    ],
    [
      'queued applyOutcome',
      { status: 'accepted', applyOutcome: 'queued', effectiveMode: { mode: 'onRequest' } }
    ]
  ])('rejects unconfirmed setApprovalMode reply (%s)', async (_label, replyPayload) => {
    const env: Record<string, string> = {
      FAKE_MUSE_SCENARIO: 'resumed-allowAll',
      FAKE_MUSE_SET_APPROVAL_REPLY: JSON.stringify(replyPayload)
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) {
        env[key] = value
      }
    }
    const h = createFakeMuseHarness('resumed-allowAll', {
      resumeSessionId: 'muse-s1',
      env
    })
    try {
      await expect(acquireAndOpen(h)).rejects.toThrow(/approval mode/i)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('updates runningPermissionMode accurately when applyAtStart settles on the final iteration', async () => {
    const h = createFakeMuseHarness('resumed-promptUnmatched', {
      permissionMode: 'own',
      approvalMode: undefined,
      disableApprovalJudge: false,
      resumeSessionId: 'muse-s1'
    })
    // Alternate between full-access and auto on iterations 0..6, then settle on auto on iteration 7 + final check.
    let reads = 0
    const sequence = [
      'full-access',
      'auto',
      'full-access',
      'auto',
      'full-access',
      'auto',
      'full-access',
      'auto',
      'auto'
    ] as const
    try {
      await acquireAndOpen(h, () => sequence[Math.min(reads++, sequence.length - 1)]!)
      expect(h.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('auto')
      expect(h.adapter.permissionModeRequiresAcquisition(IDENTITY.sessionId, 'auto')).toBe(false)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('holds turn/start via admitFreshInput until an in-flight mode change confirms and re-checks saved choice', async () => {
    const h = createFakeMuseHarness('core', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false
    })
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      let saved: 'auto' | 'full-access' = 'full-access'
      const admittedModes: string[] = []
      const outcome = await h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'admit-fresh-mode-sync',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        admitFreshInput: async (enqueue) => {
          admittedModes.push(saved)
          return commitInputDecision(enqueue(saved, false))
        }
      })
      expect(outcome.state).toBe('accepted')
      // First admission saw unconfirmed 'full-access' -> prepare/apply -> second admission confirmed and sent turn/start.
      expect(admittedModes).toEqual(['full-access', 'full-access'])
      expect(approvalModesSet(h.transitions)).toEqual(['allowAll'])
      expect(h.adapter.runningPermissionMode(sessionId)).toBe('full-access')
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('does not write stale prepareMode when saved permission narrows after admitFreshInput returns prepare', async () => {
    let saved: 'auto' | 'full-access' | 'ask' = 'auto'
    const h = createFakeMuseHarness('core', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false
    })
    try {
      await acquireAndOpen(h, () => saved)
      const { sessionId } = IDENTITY
      let calls = 0
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'narrowed-after-admit-prepare',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
          admitFreshInput: async (enqueue) => {
            calls += 1
            if (calls === 1) {
              saved = 'full-access'
              const res = commitInputDecision(enqueue('full-access', false))
              // User narrows to Ask right after serialize releases and before prepare runs.
              saved = 'ask'
              return res
            }
            return commitInputDecision(enqueue(saved, false))
          }
        })
      ).rejects.toMatchObject({ reason: 'permission', outcome: undefined })
      expect(approvalModesSet(h.transitions)).toEqual([])
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('keeps target turn on live steer, checks under admitFreshInput, and hands back unsent if refused', async () => {
    let saved: 'auto' | 'full-access' | 'ask' = 'auto'
    const h = createFakeMuseHarness('controls', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false
    })
    try {
      await acquireAndOpen(h, () => saved)
      const { sessionId } = IDENTITY
      await h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'turn-opener',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Long task' }] }
      })
      await waitUntil(() => h.adapter.liveTurnId(sessionId) === 'p:muse-s1:turn-1')
      const liveTurnId = h.adapter.liveTurnId(sessionId)!

      // (a) When Muse rejects turn/steer (-32030) for a liveTurnId message, do NOT fall through to turn/start.
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'rejected-live-steer',
          liveTurnId,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'fallback-steer' }]
          }
        })
      ).rejects.toMatchObject({
        outcome: { state: 'rejected', rejection: { kind: 'notDelivered', neverReachedAgent: true } }
      })
      // Turn 1 was never ended/replaced by a fallback turn/start.
      expect(h.adapter.liveTurnId(sessionId)).toBe(liveTurnId)

      // (b) Live steer waits for a live mode change via admitFreshInput('steer') before sending turn/steer.
      saved = 'full-access'
      const syncedKinds: string[] = []
      const syncedSteer = await h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'live-steer-mode-synced',
        liveTurnId,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Steer after mode sync' }]
        },
        admitFreshInput: async (enqueue, _signal, kind) => {
          syncedKinds.push(kind ?? 'fresh')
          return commitInputDecision(enqueue(saved, false))
        }
      })
      expect(syncedSteer.state).toBe('accepted')
      expect(syncedKinds).toEqual(['steer', 'steer'])
      expect(approvalModesSet(h.transitions)).toEqual(['allowAll'])

      // (c) Live steer re-checks saved permission after awaits and hands back unsent if replacement is needed.
      const admittedKinds: string[] = []
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'live-steer-mode-changed',
          liveTurnId,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] },
          beforeDispatch: async () => {
            saved = 'ask'
          },
          admitFreshInput: async (enqueue, _signal, kind) => {
            admittedKinds.push(kind ?? 'fresh')
            return commitInputDecision(enqueue(saved, false))
          }
        })
      ).rejects.toMatchObject({
        outcome: { state: 'rejected', rejection: { kind: 'notDelivered', neverReachedAgent: true } }
      })
      expect(admittedKinds).toEqual([])
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('serializes session/setApprovalMode calls one at a time and finishes all pending changes before turn/start', async () => {
    const env: Record<string, string> = {
      FAKE_MUSE_SCENARIO: 'core',
      FAKE_MUSE_HOLD_APPROVAL_ONCE: '1'
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) {
        env[key] = value
      }
    }
    const h = createFakeMuseHarness('core', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false,
      env
    })
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      const p1 = h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'full-access' })
      // Wait until allowAll is held in flight on the server, then queue auto and dispatch while held.
      await waitUntil(() => approvalModesSet(h.transitions).includes('allowAll'))
      const p2 = h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      let turnDispatchedAfterBoth = false
      const dispatched = h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'after-queued-mode-changes',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        admitFreshInput: async (enqueue) => {
          const res = commitInputDecision(enqueue('auto', false))
          if (res.kind === 'sent') {
            turnDispatchedAfterBoth = h.adapter.runningPermissionMode(sessionId) === 'auto'
          }
          return res
        }
      })
      await waitUntil(
        () => h.adapter.heldSends(sessionId)?.has('after-queued-mode-changes') === true
      )
      // While allowAll is still held, promptUnmatched must NOT have hit the wire and turn/start must wait.
      expect(approvalModesSet(h.transitions)).toEqual(['allowAll'])
      expect(turnDispatchedAfterBoth).toBe(false)
      // Release the held allowAll reply; promptUnmatched then runs sequentially, followed by turn/start.
      await h.adapter.refreshCommands(sessionId)
      await Promise.all([p1, p2, dispatched])
      expect(serializedTransitions(h.transitions)).not.toContain('approval-overlap:')
      expect(approvalModesSet(h.transitions)).toEqual(['allowAll', 'promptUnmatched'])
      expect(turnDispatchedAfterBoth).toBe(true)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('does not assume launch mode on session/start when Muse omits approvalMode, enforcing via setApprovalMode', async () => {
    const env: Record<string, string> = {
      FAKE_MUSE_SCENARIO: 'core',
      FAKE_MUSE_START_APPROVAL_MODE: 'none'
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) {
        env[key] = value
      }
    }
    const h = createFakeMuseHarness('core', { env })
    try {
      await acquireAndOpen(h)
      expect(approvalModesSet(h.transitions)).toEqual(['onRequest'])
      expect(h.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('ask')
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('ignores late non-terminal updates once a Muse background task, workflow, or subagent ended', () => {
    const evidence: AgentChildWorkEvidence[] = []
    const conn = stubMspConnection()
    const subagents = new MuseMspSubagents(conn, 'muse-s1', (e) => evidence.push(e))

    // Background tool call starts, completes, then receives a late inProgress update.
    subagents.handleBackgroundToolItem(
      { itemId: 'bg-1', kind: 'toolCall', tool: 'bash', background: true, status: 'inProgress' },
      10
    )
    subagents.handleBackgroundToolItem(
      { itemId: 'bg-1', kind: 'toolCall', tool: 'bash', background: true, status: 'completed' },
      20
    )
    subagents.handleBackgroundToolItem(
      { itemId: 'bg-1', kind: 'toolCall', tool: 'bash', background: true, status: 'inProgress' },
      25
    )

    // Workflow starts, completes, then receives a late running update.
    subagents.handleWorkflowItem(
      { itemId: 'wf-i1', kind: 'workflow', workflowRunId: 'wf-1', status: 'inProgress' },
      30
    )
    subagents.handleWorkflowItem(
      { itemId: 'wf-i1', kind: 'workflow', workflowRunId: 'wf-1', status: 'completed' },
      40
    )
    subagents.handleWorkflowItem(
      { itemId: 'wf-i1', kind: 'workflow', workflowRunId: 'wf-1', status: 'inProgress' },
      45
    )

    // Subagent starts, completes, then receives a late running update (live or roster hydration).
    subagents.handleSubagentItem(
      { itemId: 'sub-i1', kind: 'subagent', subagentId: 'sub-1', status: 'inProgress' },
      50
    )
    subagents.handleSubagentItem(
      { itemId: 'sub-i1', kind: 'subagent', subagentId: 'sub-1', status: 'completed' },
      60
    )
    subagents.handleSubagentItem(
      {
        itemId: 'sub-i1',
        kind: 'subagent',
        subagentId: 'sub-1',
        childSessionId: 'late-child',
        status: 'inProgress'
      },
      62
    )
    subagents.handleSubagentItem(
      { itemId: 'roster:sub-1', kind: 'subagent', subagentId: 'sub-1', status: 'inProgress' },
      65
    )

    expect(subagents.hasLiveWork).toBe(false)
    expect(evidence.filter((e) => e.type === 'live')).toHaveLength(3)
    expect(evidence.filter((e) => e.type === 'ended')).toHaveLength(3)
  })

  it('matches Orca prefixed liveTurnId (mspSessionId namespace) and sends plain MSP turnId on turn/steer', async () => {
    const h = createFakeMuseHarness('controls', {
      permissionMode: 'auto',
      approvalMode: 'promptUnmatched',
      disableApprovalJudge: false
    })
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      await h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'opener',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Long task' }] }
      })
      await waitUntil(() => h.adapter.liveTurnId(sessionId) !== null)
      const journalTurnId = h.adapter.liveTurnId(sessionId)!
      expect(journalTurnId).toBe('p:muse-s1:turn-1')

      const steered = await h.adapter.dispatch({
        sessionId,
        fence: 1,
        clientMessageId: 'send-all-steer',
        liveTurnId: journalTurnId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Steer batch' }] }
      })
      expect(steered.state).toBe('accepted')
      await waitUntil(() => serializedTransitions(h.transitions).includes('steer-expected:turn-1'))
      expect(serializedTransitions(h.transitions)).not.toContain('steer-expected:p:')
      expect(
        await h.adapter.interruptTurn({ sessionId, fence: 1, turnId: 'p:muse-s1:stale-turn' })
      ).toMatchObject({ cancelled: false })
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('returns unknown when turn/start or turn/steer times out after write, and rejected before write', async () => {
    let writeBeforeThrow = true
    const conn = stubMspConnection({
      command: async (method, _params, options) => {
        if (writeBeforeThrow) {
          options?.onWrite?.()
        }
        throw new MspTimeoutError(method, 30_000)
      }
    })
    const { launch } = createFakeMuseHarness('controls', FULL_ACCESS_LAUNCH)
    const noop = () => {}
    const lane = new JsonlRpcTimelineLane({
      sink: { tryAppendTransition: () => ({ accepted: true as const }), setActivity: noop },
      sessionId: IDENTITY.sessionId,
      agent: 'muse',
      generation: 'g1',
      namespace: 'muse-s1',
      pauseReading: noop,
      resumeReading: noop,
      onInputAccepted: noop,
      onFailed: noop
    })
    const prompts = new MuseMspPrompts(conn, lane, 'muse-s1')
    const subagents = new MuseMspSubagents(conn, 'muse-s1', noop)
    const timeline = new MuseMspTimeline(conn, 'muse-s1', prompts, subagents, {
      onAsyncEvents: noop
    })
    const approval = new MuseMspSessionApprovalMode(conn, launch)
    approval.observe('allowAll')
    const dispatch = (clientMessageId: string, liveTurnId?: string) =>
      dispatchMuseMspTurn({
        orcaSessionId: IDENTITY.sessionId,
        mspSessionId: 'muse-s1',
        connection: conn,
        lane,
        timeline,
        heldSends: new Set(),
        pendingTurnItems: new Map(),
        getCurrentOptions: () => ({}),
        approval,
        applyOption: async () => ({}),
        input: {
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId,
          ...(liveTurnId ? { liveTurnId } : {}),
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
        }
      })
    expect((await dispatch('timed-out-start')).state).toBe('unknown')
    lane.apply(
      timeline.handleNotification('turn/started', { sessionId: 'muse-s1', turnId: 't1' }, 10)
    )
    expect((await dispatch('timed-out-steer', 'p:muse-s1:t1')).state).toBe('unknown')
    writeBeforeThrow = false
    expect((await dispatch('pre-write-fail')).state).toBe('rejected')
  })

  it('preserves refusal visibility when a newer mode change replaces an in-flight refused change', async () => {
    const h = createFakeMuseHarness('refuses-mode-changes', {
      ...FULL_ACCESS_LAUNCH,
      env: {
        ...envWith({
          FAKE_MUSE_SCENARIO: 'refuses-mode-changes',
          FAKE_MUSE_HOLD_REFUSED_APPROVAL: '1'
        })
      }
    })
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      const catchMessage = (p: Promise<void>) =>
        p.then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : String(error))
        )
      const refusedAuto = catchMessage(
        h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      )
      await waitUntil(() => approvalModesSet(h.transitions).includes('promptUnmatched'))
      const newerFull = catchMessage(
        h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'full-access' })
      )
      await h.adapter.refreshCommands(sessionId)
      expect(await refusedAuto).toContain('Mode change refused')
      expect(await newerFull).toContain('Mode change refused')
      expect(h.adapter.runningPermissionMode(sessionId)).toBeUndefined()
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'full-access')).toBe(true)
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('holds dispatch while resumed subagent/list hydration is loading and marks unverifiable if it fails', async () => {
    const held = createFakeMuseHarness('resumed-allowAll', {
      ...FULL_ACCESS_LAUNCH,
      resumeSessionId: 'muse-s1',
      env: envWith({ FAKE_MUSE_SCENARIO: 'resumed-allowAll', FAKE_MUSE_HOLD_SUBAGENT_LIST: '1' })
    })
    try {
      await acquireAndOpen(held)
      const { sessionId } = IDENTITY
      expect(held.adapter.holdsDispatch(sessionId)).toBe(true)
      expect(held.adapter.permissionReplacementUnverifiable(sessionId)).toBe(false)
      await held.adapter.refreshCommands(sessionId)
      await waitUntil(() => !held.adapter.holdsDispatch(sessionId))
      expect(held.workCleared).toContain(sessionId)
    } finally {
      await held.adapter.closeAll()
    }

    const failed = createFakeMuseHarness('resumed-allowAll', {
      ...FULL_ACCESS_LAUNCH,
      resumeSessionId: 'muse-s1',
      env: envWith({ FAKE_MUSE_SCENARIO: 'resumed-allowAll', FAKE_MUSE_FAIL_SUBAGENT_LIST: '1' })
    })
    try {
      await acquireAndOpen(failed)
      const { sessionId } = IDENTITY
      await waitUntil(() => failed.adapter.permissionReplacementUnverifiable(sessionId))
      expect(failed.adapter.holdsDispatch(sessionId)).toBe(false)
      expect(failed.workCleared).toContain(sessionId)
    } finally {
      await failed.adapter.closeAll()
    }
  })
})

function envWith(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = { ...extra }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !(key in env)) {
      env[key] = value
    }
  }
  return env
}
