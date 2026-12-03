import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ webContents: { fromId: () => undefined } }))
vi.mock('./browser-password-agent-approval', () => ({ decideBrowserPasswordAgentUse: vi.fn() }))
vi.mock('./browser-password-vault-access', () => ({ browserPasswordVaultForGuest: vi.fn() }))
vi.mock('./browser-password-agent-guests', () => ({
  browserPasswordAgentGuest: vi.fn(),
  requestBrowserPasswordAgentReply: vi.fn()
}))

import { BROWSER_PASSWORDS_TO_GUEST_CHANNELS } from '../../shared/browser/passwords/browser-passwords-types'
import type {
  BrowserPasswordAgentFillOutcome,
  BrowserPasswordAgentFillRequest
} from '../../shared/browser/passwords/browser-password-agent-login'
import type { BrowserPasswordAgentDecision } from './browser-password-agent-approval'
import {
  loginWithBrowserPasswordForAgent,
  listBrowserPasswordLoginsForAgent,
  type BrowserPasswordAgentLoginDeps,
  type BrowserPasswordAgentLoginInput
} from './browser-password-agent-login'
import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  assertBrowserPasswordAgentMayRead,
  claimBrowserPasswordAgentScript,
  resetBrowserPasswordAgentPageGuardsForTests
} from './browser-password-agent-page-guard'
import type { BrowserPasswordLoginOutcome } from './browser-password-login-tracker'
import type { WebContents } from 'electron'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'

// Made up for this test; it must never show up in a result.
const SECRET = 'Zq-made-up-test-secret-7731'
const ORIGIN = 'https://login.example.test'
const GUEST_ID = 41

type Scenario = {
  origin?: string
  entries?: { id: string; origin: string; username: string }[]
  decision?: BrowserPasswordAgentDecision
  fill?: BrowserPasswordAgentFillOutcome | 'no-reply'
  submitted?: boolean
  verdict?: BrowserPasswordLoginOutcome
  challengeAfter?: boolean
  duringDecision?: (frame: { origin: string }) => void
}

function isFillRequest(request: { requestId: string }): request is BrowserPasswordAgentFillRequest {
  return 'password' in request && 'submit' in request
}

function setup(scenario: Scenario = {}) {
  const frame = { origin: scenario.origin ?? ORIGIN, isDestroyed: () => false, detached: false }
  const guest = { id: GUEST_ID, isDestroyed: () => false, mainFrame: frame }
  const fillRequests: BrowserPasswordAgentFillRequest[] = []
  let listener: ((outcome: BrowserPasswordLoginOutcome) => void) | null = null
  const vault = {
    list: vi.fn(() => ({
      ok: true as const,
      value: (scenario.entries ?? [{ id: 'e1', origin: ORIGIN, username: 'alice' }]).map((e) => ({
        ...e,
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null
      }))
    })),
    getPassword: vi.fn((_id: string) => ({ ok: true as const, value: SECRET })),
    markUsed: vi.fn()
  }
  const decide = vi.fn(async () => {
    scenario.duringDecision?.(frame)
    const allowed: BrowserPasswordAgentDecision = { allowed: true, via: 'e2e' }
    return scenario.decision ?? allowed
  })
  const request = vi.fn<BrowserPasswordAgentLoginDeps['request']>(async (_guest, channel, req) => {
    if (channel === BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentFill && isFillRequest(req)) {
      fillRequests.push(req)
      if (scenario.fill === 'no-reply') {
        return null
      }
      const outcome = scenario.fill ?? 'filled'
      const submitted = scenario.submitted ?? req.submit
      if (outcome === 'filled' && submitted && scenario.verdict) {
        listener?.(scenario.verdict)
      }
      return { requestId: req.requestId, outcome, submitted }
    }
    return { requestId: req.requestId, challenge: scenario.challengeAfter === true }
  })
  const deps: BrowserPasswordAgentLoginDeps = {
    resolveGuest: () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only id, isDestroyed and mainFrame, all faked here.
      guest: guest as unknown as WebContents,
      tracker: {
        awaitNextAttemptOutcome: (l) => {
          listener = l
          return () => {
            listener = null
          }
        }
      },
      vault,
      clearFocus: () => {}
    }),
    decide,
    request,
    wait: () => ({ promise: new Promise<void>(() => {}), cancel: () => {} })
  }
  const input = (
    over: Partial<BrowserPasswordAgentLoginInput> = {}
  ): BrowserPasswordAgentLoginInput => ({
    guestWebContentsId: GUEST_ID,
    submit: true,
    caller: LOCAL_CLI_RPC_CALLER,
    agentSessionId: undefined,
    networkTaint: null,
    ...over
  })
  return { deps, input, vault, decide, request, fillRequests, frame }
}

describe('loginWithBrowserPasswordForAgent', () => {
  beforeEach(() => resetBrowserPasswordAgentPageGuardsForTests())

  it('signs in: password goes only into the fill request, never into the result', async () => {
    const t = setup({ verdict: 'succeeded' })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result).toEqual({ status: 'signed_in', entryId: 'e1' })
    expect(t.fillRequests).toHaveLength(1)
    expect(t.fillRequests[0]).toMatchObject({ username: 'alice', password: SECRET, submit: true })
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(t.vault.markUsed).toHaveBeenCalledWith('e1')
  })

  it('reports failed once and never fills again', async () => {
    const t = setup({ verdict: 'failed' })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result.status).toBe('failed')
    expect(t.fillRequests).toHaveLength(1)
  })

  it('declined: denied, and the vault password is never even read', async () => {
    const t = setup({ decision: { allowed: false, reason: 'declined' } })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result.status).toBe('denied')
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.request).not.toHaveBeenCalled()
  })

  it('unavailable prompt (Touch ID locked out) is denied too', async () => {
    const t = setup({ decision: { allowed: false, reason: 'unavailable' } })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('denied')
    expect(t.request).not.toHaveBeenCalled()
  })

  it('a login for another origin is not used', async () => {
    const t = setup({
      origin: 'https://evil.example.test',
      entries: [{ id: 'e1', origin: ORIGIN, username: 'alice' }]
    })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result.status).toBe('no_vault_item')
    expect(t.decide).not.toHaveBeenCalled()
    expect(t.request).not.toHaveBeenCalled()
  })

  it('an --entry id from another origin is not used', async () => {
    const t = setup({
      entries: [
        { id: 'e1', origin: ORIGIN, username: 'alice' },
        { id: 'e2', origin: 'https://evil.example.test', username: 'alice' }
      ]
    })
    expect(
      (await loginWithBrowserPasswordForAgent(t.input({ entryId: 'e2' }), t.deps)).status
    ).toBe('no_vault_item')
  })

  it('several logins: ambiguous with candidates, no prompt', async () => {
    const t = setup({
      entries: [
        { id: 'e1', origin: ORIGIN, username: 'alice' },
        { id: 'e2', origin: ORIGIN, username: 'bob' }
      ]
    })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result.status).toBe('ambiguous')
    expect(result.candidates?.map((c) => c.id)).toEqual(['e1', 'e2'])
    expect(t.decide).not.toHaveBeenCalled()
  })

  it('page_tainted when agent script ran first, before asking anyone', async () => {
    const t = setup()
    claimBrowserPasswordAgentScript(GUEST_ID, 'eval')
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('page_tainted')
    expect(t.decide).not.toHaveBeenCalled()
  })

  it('page_tainted when network capture is on', async () => {
    const t = setup()
    const result = await loginWithBrowserPasswordForAgent(
      t.input({ networkTaint: 'capture on' }),
      t.deps
    )
    expect(result.status).toBe('page_tainted')
  })

  it('page_tainted when script runs while the user is confirming', async () => {
    const t = setup({ duringDecision: () => claimBrowserPasswordAgentScript(GUEST_ID, 'eval') })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('page_tainted')
    expect(t.vault.getPassword).not.toHaveBeenCalled()
  })

  it('fills nothing when the page changed origin during the prompt', async () => {
    const t = setup({ duringDecision: (frame) => (frame.origin = 'https://evil.example.test') })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('no_login_form')
    expect(t.request).not.toHaveBeenCalled()
  })

  it('blocks script and value reads after a fill', async () => {
    const t = setup({ verdict: 'failed' })
    await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    expect(() => assertBrowserPasswordAgentMayRead(GUEST_ID, '`get value`')).toThrow()
  })

  it('keeps the page blocked when the preload does not answer', async () => {
    const t = setup({ fill: 'no-reply' })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('timeout')
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'exec')).toThrow()
  })

  it('unblocks the page when the preload wrote no password', async () => {
    const t = setup({ fill: 'challenge' })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('needs_human')
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).not.toThrow()
    expect(t.vault.markUsed).not.toHaveBeenCalled()
  })

  it('needs_human when a code or passkey screen follows the submit', async () => {
    const t = setup({ verdict: 'succeeded', challengeAfter: true })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('needs_human')
  })

  it('without --submit returns filled', async () => {
    const t = setup()
    const result = await loginWithBrowserPasswordForAgent(t.input({ submit: false }), t.deps)
    expect(result.status).toBe('filled')
    expect(t.fillRequests[0].submit).toBe(false)
  })
})

describe('listBrowserPasswordLoginsForAgent', () => {
  it('lists exact-origin logins without any value', () => {
    const t = setup({
      entries: [
        { id: 'e1', origin: ORIGIN, username: 'alice' },
        { id: 'e2', origin: 'https://example.test', username: 'alice' }
      ]
    })
    const result = listBrowserPasswordLoginsForAgent(GUEST_ID, t.deps)
    expect(result).toEqual({
      origin: ORIGIN,
      entries: [{ id: 'e1', origin: ORIGIN, username: 'alice', lastUsedAt: null }]
    })
    expect(t.vault.getPassword).not.toHaveBeenCalled()
  })
})
