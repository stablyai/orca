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
})
