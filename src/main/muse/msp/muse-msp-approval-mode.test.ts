// A Muse chat must never run with more access than the person chose in Orca.

import { describe, expect, it } from 'vitest'
import {
  acquireAndOpen,
  approvalModesSet,
  createFakeMuseHarness,
  FULL_ACCESS_LAUNCH,
  IDENTITY,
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
      const refused = { reason: 'replaced', outcome: undefined }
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
      // Release the held allowAll reply via promptUnmatched; allowAll still resolves cleanly.
      void h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' }).catch(() => {})
      await expect(heldUpdate).resolves.toBeUndefined()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('restores Muse’s initial mode when switching back to own after an intervening startup override', async () => {
    const h = createFakeMuseHarness('resumed-promptUnmatched', {
      ...FULL_ACCESS_LAUNCH,
      resumeSessionId: 'muse-s1'
    })
    try {
      await acquireAndOpen(h, () =>
        approvalModesSet(h.transitions).length === 0 ? 'full-access' : 'own'
      )
      expect(approvalModesSet(h.transitions)).toEqual(['allowAll', 'promptUnmatched'])
      expect(h.adapter.runningPermissionMode(IDENTITY.sessionId)).toBe('own')
    } finally {
      await h.adapter.closeAll()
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
      ).rejects.toMatchObject({ reason: 'replaced', outcome: undefined })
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
      ).rejects.toMatchObject({ reason: 'replaced', outcome: undefined })
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })

  it('ignores a late confirmed reply from a superseded setApprovalMode after a newer refusal', async () => {
    const env: Record<string, string> = {
      FAKE_MUSE_SCENARIO: 'refuses-mode-changes',
      FAKE_MUSE_LATE_ALLOW_ALL_AFTER_ERROR: '1'
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) {
        env[key] = value
      }
    }
    const h = createFakeMuseHarness('refuses-mode-changes', { ...FULL_ACCESS_LAUNCH, env })
    try {
      await acquireAndOpen(h)
      const { sessionId } = IDENTITY
      const stale = h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'full-access' })
      await waitUntil(() => approvalModesSet(h.transitions).includes('allowAll'))
      await expect(
        h.adapter.applyPermissionMode({ sessionId, fence: 1, mode: 'auto' })
      ).rejects.toThrow('Mode change refused')
      await stale
      expect(h.adapter.runningPermissionMode(sessionId)).toBeUndefined()
      expect(h.adapter.permissionModeRequiresAcquisition(sessionId, 'full-access')).toBe(true)
      await expect(
        h.adapter.dispatch({
          sessionId,
          fence: 1,
          clientMessageId: 'after-late-stale-reply',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }
        })
      ).rejects.toMatchObject({ reason: 'replaced', outcome: undefined })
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
      ).rejects.toMatchObject({ reason: 'replaced', outcome: undefined })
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
          return enqueue(saved, false)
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
              const res = enqueue('full-access', false)
              // User narrows to Ask right after serialize releases and before prepare runs.
              saved = 'ask'
              return res
            }
            return enqueue(saved, false)
          }
        })
      ).rejects.toMatchObject({ reason: 'replaced', outcome: undefined })
      expect(approvalModesSet(h.transitions)).toEqual([])
      expect(h.adapter.liveTurnId(sessionId)).toBeNull()
    } finally {
      await h.adapter.closeAll()
    }
  })
})
