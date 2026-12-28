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
})
