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
import type {
  BrowserPasswordAgentAccess,
  BrowserPasswordAgentAuditRecord
} from '../../shared/browser/passwords/browser-password-agent-access'
import type { BrowserPasswordAgentDecision } from './browser-password-agent-approval'
import {
  BROWSER_PASSWORD_AGENT_BUSY_CODE,
  BROWSER_PASSWORD_AGENT_NOT_RECORDED_DETAIL,
  BROWSER_PASSWORD_AGENT_SHORT_PASSWORD_DETAIL,
  loginWithBrowserPasswordForAgent,
  listBrowserPasswordLoginsForAgent,
  type BrowserPasswordAgentLoginInput
} from './browser-password-agent-login'
import type { BrowserPasswordAgentLoginDeps } from './browser-password-agent-login-deps'
import {
  BROWSER_PASSWORD_AGENT_CHANGED_DETAIL,
  BROWSER_PASSWORD_AGENT_RULE_CHANGED_DETAIL
} from './browser-password-agent-login-recheck'
import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  assertBrowserPasswordAgentMayRead,
  browserPasswordAgentDocumentChanged,
  claimBrowserPasswordAgentScript,
  resetBrowserPasswordAgentPageGuardsForTests
} from './browser-password-agent-page-guard'
import type { BrowserPasswordLoginOutcome } from './browser-password-login-tracker'
import { browserPasswordAgentFilledValues } from './browser-password-agent-filled-values'
import type { BrowserPasswordStoreResult } from './browser-password-vault-file'
import type { WebContents } from 'electron'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'

// Made up for this test; it must never show up in a result.
const SECRET = 'Zq-made-up-test-secret-7731'
/** Each saved login has its own made-up password, so a test can tell which login filled. */
const passwordOf = (id: string): string => (id === 'e1' ? SECRET : `${SECRET}-for-${id}`)
const ORIGIN = 'https://login.example.test'
const GUEST_ID = 41

type Scenario = {
  origin?: string
  entries?: {
    id: string
    origin: string
    username: string
    agentAccess?: BrowserPasswordAgentAccess
  }[]
  decision?: BrowserPasswordAgentDecision
  fill?: BrowserPasswordAgentFillOutcome | 'no-reply'
  submitted?: boolean
  verdict?: BrowserPasswordLoginOutcome
  /** What the page says when asked for a code or CAPTCHA screen after the submit. */
  challengeAfter?: boolean | 'no-reply'
  duringDecision?: (frame: { origin: string }) => void
  password?: string
  /** The agent login record cannot be written (a full disk, no secure storage). */
  unwritable?: boolean
  /** Another tab than GUEST_ID. */
  guestId?: number
  /** Runs while the started line of the agent login record is being written. */
  duringStartedWrite?: () => void
}

function isFillRequest(request: { requestId: string }): request is BrowserPasswordAgentFillRequest {
  return 'password' in request && 'submit' in request
}

function setup(scenario: Scenario = {}) {
  const frame = { origin: scenario.origin ?? ORIGIN, isDestroyed: () => false, detached: false }
  const guestId = scenario.guestId ?? GUEST_ID
  const guest = { id: guestId, isDestroyed: () => false, mainFrame: frame }
  const fillRequests: BrowserPasswordAgentFillRequest[] = []
  // The record's results as each fill went out.
  const recordedAtFill: string[][] = []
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
    getPassword: vi.fn((id: string): BrowserPasswordStoreResult<string> => ({
      ok: true,
      value: scenario.password ?? passwordOf(id)
    })),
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
      recordedAtFill.push(audits.map((line) => line.result))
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
    if (scenario.challengeAfter === 'no-reply') {
      return null
    }
    return { requestId: req.requestId, challenge: scenario.challengeAfter === true }
  })
  const audits: BrowserPasswordAgentAuditRecord[] = []
  const deps: BrowserPasswordAgentLoginDeps = {
    resolveGuest: () => ({
      browserProfileId: 'default',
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
    wait: () => ({ promise: new Promise<void>(() => {}), cancel: () => {} }),
    audit: async (record) => {
      if (scenario.unwritable) {
        return false
      }
      if (record.result === 'started') {
        scenario.duringStartedWrite?.()
      }
      audits.push(record)
      return true
    }
  }
  const input = (
    over: Partial<BrowserPasswordAgentLoginInput> = {}
  ): BrowserPasswordAgentLoginInput => ({
    guestWebContentsId: guestId,
    submit: true,
    caller: LOCAL_CLI_RPC_CALLER,
    agentSessionId: undefined,
    bot: { kind: 'owner' },
    networkTaint: () => null,
    inPageTurn: (work) => work(),
    ...over
  })
  /** The tracker tells the login how its submit ended. */
  const hear = (outcome: BrowserPasswordLoginOutcome): void => listener?.(outcome)
  return { deps, input, vault, decide, request, fillRequests, recordedAtFill, frame, audits, hear }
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

  it('keeps the filled value for reply scrubbing from the moment of the fill', async () => {
    const t = setup({ fill: 'filled' })
    expect(browserPasswordAgentFilledValues()).toEqual([])
    const result = await loginWithBrowserPasswordForAgent(t.input({ submit: false }), t.deps)
    expect(result.status).toBe('filled')
    expect(browserPasswordAgentFilledValues()).toEqual([SECRET])
  })

  it('a password under 8 characters is not filled: needs_human, page left as it was', async () => {
    const short = 'Zq-7731'
    const t = setup({ password: short })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result).toEqual({
      status: 'needs_human',
      entryId: 'e1',
      detail: BROWSER_PASSWORD_AGENT_SHORT_PASSWORD_DETAIL
    })
    expect(JSON.stringify(result)).not.toContain(short)
    expect(t.fillRequests).toHaveLength(0)
    expect(browserPasswordAgentFilledValues()).toEqual([])
    expect(() => assertBrowserPasswordAgentMayRead(GUEST_ID, '`get value`')).not.toThrow()
    expect(t.audits).toEqual([
      expect.objectContaining({ result: 'started', entryId: 'e1' }),
      expect.objectContaining({ result: 'needs_human', entryId: 'e1' })
    ])
  })

  it('fills only once the started line is on disk', async () => {
    const t = setup({ verdict: 'succeeded' })
    await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(t.recordedAtFill).toEqual([['started']])
  })

  it('fills nothing, and says failed, when the record cannot be written', async () => {
    const t = setup({ verdict: 'succeeded', unwritable: true })
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result).toEqual({
      status: 'failed',
      entryId: 'e1',
      detail: BROWSER_PASSWORD_AGENT_NOT_RECORDED_DETAIL
    })
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.request).not.toHaveBeenCalled()
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).not.toThrow()
    expect(JSON.stringify(result)).not.toContain(SECRET)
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

  it('--entry fills that login, its username with its own password', async () => {
    const t = setup({
      entries: [
        { id: 'e1', origin: ORIGIN, username: 'alice' },
        { id: 'e2', origin: ORIGIN, username: 'bob' }
      ],
      verdict: 'succeeded'
    })
    const result = await loginWithBrowserPasswordForAgent(t.input({ entryId: 'e2' }), t.deps)
    expect(result).toEqual({ status: 'signed_in', entryId: 'e2' })
    expect(t.vault.getPassword).toHaveBeenCalledWith('e2')
    expect(t.fillRequests).toEqual([
      expect.objectContaining({ username: 'bob', password: passwordOf('e2') })
    ])
    expect(t.vault.markUsed).toHaveBeenCalledWith('e2')
    expect(JSON.stringify(result)).not.toContain(SECRET)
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
      t.input({ networkTaint: () => 'capture on' }),
      t.deps
    )
    expect(result.status).toBe('page_tainted')
  })

  it('page_tainted when script runs while the user is confirming', async () => {
    const t = setup({ duringDecision: () => claimBrowserPasswordAgentScript(GUEST_ID, 'eval') })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('page_tainted')
    expect(t.vault.getPassword).not.toHaveBeenCalled()
  })

  it('page_tainted when network capture starts while the user is confirming', async () => {
    let capturing = false
    const t = setup({ duringDecision: () => (capturing = true) })
    const result = await loginWithBrowserPasswordForAgent(
      t.input({ networkTaint: () => (capturing ? 'capture on' : null) }),
      t.deps
    )
    expect(result).toMatchObject({ status: 'page_tainted', detail: 'capture on' })
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.fillRequests).toEqual([])
  })

  it('fills nothing when the user turned agent use off while confirming', async () => {
    const entries: NonNullable<Scenario['entries']> = [
      { id: 'e1', origin: ORIGIN, username: 'alice' }
    ]
    const t = setup({
      entries,
      duringDecision: () => (entries[0] = { ...entries[0], agentAccess: { mode: 'never' } })
    })
    expect(await loginWithBrowserPasswordForAgent(t.input({ submit: false }), t.deps)).toEqual({
      status: 'denied',
      entryId: 'e1',
      detail: expect.stringContaining('Agent use is off for this saved login')
    })
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.fillRequests).toEqual([])
  })

  it.each([
    ['renamed', (entries: NonNullable<Scenario['entries']>) => (entries[0].username = 'alice.new')],
    ['deleted', (entries: NonNullable<Scenario['entries']>) => entries.splice(0)],
    [
      'moved to another site',
      (entries: NonNullable<Scenario['entries']>) =>
        (entries[0].origin = 'https://other.example.test')
    ]
  ])('fills nothing when the login was %s while the user was confirming', async (_label, edit) => {
    const entries: NonNullable<Scenario['entries']> = [
      { id: 'e1', origin: ORIGIN, username: 'alice' }
    ]
    const t = setup({ entries, duringDecision: () => edit(entries) })
    expect(await loginWithBrowserPasswordForAgent(t.input(), t.deps)).toEqual({
      status: 'needs_human',
      entryId: 'e1',
      detail: BROWSER_PASSWORD_AGENT_CHANGED_DETAIL
    })
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.fillRequests).toEqual([])
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).not.toThrow()
  })

  it('checks for capture again in the page turn, after the commands queued before the login', async () => {
    let capturing = false
    const t = setup({ verdict: 'succeeded' })
    const result = await loginWithBrowserPasswordForAgent(
      t.input({
        networkTaint: () => (capturing ? 'Network capture is on for this tab.' : null),
        // A `capture start` queued before the login ends before the login's turn.
        inPageTurn: async (work) => {
          capturing = true
          return work()
        }
      }),
      t.deps
    )
    expect(result).toEqual({
      status: 'page_tainted',
      entryId: 'e1',
      detail: 'Network capture is on for this tab.'
    })
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.fillRequests).toEqual([])
  })

  it("fills in the page's turn and waits for the verdict after it", async () => {
    const t = setup()
    const steps: string[] = []
    const send = t.deps.request
    t.deps.request = async (...args) => {
      steps.push('fill')
      return send(...args)
    }
    const login = loginWithBrowserPasswordForAgent(
      t.input({
        inPageTurn: async (work) => {
          steps.push('turn')
          try {
            return await work()
          } finally {
            steps.push('turn over')
          }
        }
      }),
      t.deps
    )
    await vi.waitFor(() => expect(steps).toEqual(['turn', 'fill', 'turn over']))
    t.hear('succeeded')
    expect(await login).toEqual({ status: 'signed_in', entryId: 'e1' })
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

  it('keeps an earlier fill protected when a later login on the same page wrote no password', async () => {
    const first = setup({ verdict: 'failed' })
    await loginWithBrowserPasswordForAgent(first.input(), first.deps)
    const second = setup({ fill: 'challenge' })
    expect((await loginWithBrowserPasswordForAgent(second.input(), second.deps)).status).toBe(
      'needs_human'
    )
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    expect(() => assertBrowserPasswordAgentMayRead(GUEST_ID, '`get value`')).toThrow()
  })

  it('refuses a second login on a tab while one runs there, and lets another tab sign in', async () => {
    // The first login's fill answers only once the other calls are made.
    const first = setup({ verdict: 'succeeded' })
    let answerFirst: () => void = () => {}
    const firstAnswered = new Promise<void>((resolve) => (answerFirst = resolve))
    const fillFirst = first.deps.request
    first.deps.request = async (...args) => {
      await firstAnswered
      return fillFirst(...args)
    }
    const firstLogin = loginWithBrowserPasswordForAgent(first.input(), first.deps)
    // Why finally: a failed check must still end the first login, or its tab stays busy for the
    // tests after this one.
    try {
      await vi.waitFor(() => expect(first.vault.getPassword).toHaveBeenCalled())

      const sameTab = setup({ verdict: 'succeeded' })
      await expect(loginWithBrowserPasswordForAgent(sameTab.input(), sameTab.deps)).rejects.toThrow(
        expect.objectContaining({ code: BROWSER_PASSWORD_AGENT_BUSY_CODE })
      )
      expect(sameTab.decide).not.toHaveBeenCalled()
      expect(sameTab.vault.getPassword).not.toHaveBeenCalled()
      expect(sameTab.audits).toMatchObject([{ result: 'error' }])

      const otherTab = setup({ verdict: 'succeeded', guestId: GUEST_ID + 1 })
      expect((await loginWithBrowserPasswordForAgent(otherTab.input(), otherTab.deps)).status).toBe(
        'signed_in'
      )
    } finally {
      answerFirst()
      await firstLogin.catch(() => {})
    }
    expect(await firstLogin).toEqual({ status: 'signed_in', entryId: 'e1' })
    const after = setup({ verdict: 'succeeded' })
    expect((await loginWithBrowserPasswordForAgent(after.input(), after.deps)).status).toBe(
      'signed_in'
    )
  })

  it('frees the page once its document check says no, after a login there that wrote nothing', async () => {
    let answerCheck: (vaultFilled: boolean | null) => void = () => {}
    resetBrowserPasswordAgentPageGuardsForTests(
      () => new Promise<boolean | null>((resolve) => (answerCheck = resolve))
    )
    const earlier = setup({ verdict: 'failed' })
    await loginWithBrowserPasswordForAgent(earlier.input(), earlier.deps)
    // The tab left the filled page; Orca is asking the new document whether it is that one.
    browserPasswordAgentDocumentChanged(GUEST_ID)
    const t = setup({ fill: 'challenge' })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('needs_human')
    // Not before the check answers: the new document may still be the filled one.
    expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    expect(() => assertBrowserPasswordAgentMayRead(GUEST_ID, '`get value`')).toThrow()
    answerCheck(false)
    await vi.waitFor(() =>
      expect(() => claimBrowserPasswordAgentScript(GUEST_ID, 'eval')).not.toThrow()
    )
  })

  it('needs_human when a code or passkey screen follows the submit', async () => {
    const t = setup({ verdict: 'succeeded', challengeAfter: true })
    expect((await loginWithBrowserPasswordForAgent(t.input(), t.deps)).status).toBe('needs_human')
  })

  it('is not signed_in when the page does not answer the check for a code screen', async () => {
    const t = setup({ verdict: 'succeeded', challengeAfter: 'no-reply' })
    expect(await loginWithBrowserPasswordForAgent(t.input(), t.deps)).toEqual({
      status: 'timeout',
      entryId: 'e1',
      detail: expect.stringContaining('did not answer')
    })
    const failed = setup({ verdict: 'failed', challengeAfter: 'no-reply' })
    expect((await loginWithBrowserPasswordForAgent(failed.input(), failed.deps)).status).toBe(
      'failed'
    )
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

describe('agent access and the agent login record', () => {
  beforeEach(() => resetBrowserPasswordAgentPageGuardsForTests())

  const allowBot1: BrowserPasswordAgentAccess = {
    mode: 'allow',
    callers: [{ kind: 'bot', botId: 'bot-1' }]
  }
  const entryWith = (agentAccess?: BrowserPasswordAgentAccess) => [
    { id: 'e1', origin: ORIGIN, username: 'alice', agentAccess }
  ]

  it('a verified bot on the allow list signs in with no prompt, recorded as allow-rule', async () => {
    const t = setup({ entries: entryWith(allowBot1), verdict: 'succeeded' })
    const result = await loginWithBrowserPasswordForAgent(
      t.input({ bot: { kind: 'bot', botId: 'bot-1', name: 'Scout' } }),
      t.deps
    )
    expect(result).toEqual({ status: 'signed_in', entryId: 'e1' })
    expect(t.decide).not.toHaveBeenCalled()
    const line = {
      at: expect.any(Number),
      entryId: 'e1',
      pageOrigin: ORIGIN,
      browserProfileId: 'default',
      caller: { kind: 'bot', id: 'bot-1', verified: true },
      action: 'login',
      approval: 'allow-rule',
      useId: t.audits[0].useId
    }
    expect(t.audits).toEqual([
      { ...line, result: 'started' },
      { ...line, result: 'signed_in' }
    ])
    expect(t.audits[0].useId).toEqual(expect.any(String))
  })

  it.each<[string, BrowserPasswordAgentAccess]>([
    ['switched to ask', { mode: 'ask' }],
    ['dropped the bot from its list', { mode: 'allow', callers: [{ kind: 'bot', botId: 'bot-2' }] }]
  ])(
    'an allow rule the owner %s while the started line is written fills nothing',
    async (_label, changed) => {
      const scenario: Scenario = { entries: entryWith(allowBot1), verdict: 'succeeded' }
      scenario.duringStartedWrite = () => {
        scenario.entries = entryWith(changed)
      }
      const t = setup(scenario)
      const result = await loginWithBrowserPasswordForAgent(
        t.input({ bot: { kind: 'bot', botId: 'bot-1', name: 'Scout' } }),
        t.deps
      )
      expect(result).toEqual({
        status: 'denied',
        entryId: 'e1',
        detail: BROWSER_PASSWORD_AGENT_RULE_CHANGED_DETAIL
      })
      expect(t.vault.getPassword).not.toHaveBeenCalled()
      expect(t.fillRequests).toEqual([])
      expect(t.audits.map((line) => `${line.result}/${line.approval}`)).toEqual([
        'started/allow-rule',
        'denied/allow-rule'
      ])
    }
  )

  it('a verified bot not on the list is asked', async () => {
    const t = setup({ entries: entryWith(allowBot1), verdict: 'succeeded' })
    await loginWithBrowserPasswordForAgent(
      t.input({ bot: { kind: 'bot', botId: 'bot-2', name: 'Forge' } }),
      t.deps
    )
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.audits[0]).toMatchObject({
      caller: { kind: 'bot', id: 'bot-2', verified: true },
      approval: 'dialog'
    })
  })

  it('a self-reported session id is asked even when the list names that id', async () => {
    const t = setup({
      entries: entryWith({ mode: 'allow', callers: [{ kind: 'bot', botId: 'sess-1' }] }),
      decision: { allowed: true, via: 'touch-id' },
      verdict: 'succeeded'
    })
    await loginWithBrowserPasswordForAgent(t.input({ agentSessionId: 'sess-1' }), t.deps)
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.audits[0]).toMatchObject({
      caller: { kind: 'agent-session', id: 'sess-1', verified: false },
      approval: 'touch-id'
    })
  })

  it('a deleted bot, whose token names no bot now, is asked even though its id is listed', async () => {
    const t = setup({ entries: entryWith(allowBot1), verdict: 'succeeded' })
    await loginWithBrowserPasswordForAgent(t.input({ bot: { kind: 'ended' } }), t.deps)
    expect(t.decide).toHaveBeenCalledTimes(1)
    expect(t.audits[0].caller).toEqual({ kind: 'bot', id: null, verified: false })
  })

  it('never: --entry is denied with agent use off, not no_vault_item, and nothing is read', async () => {
    const t = setup({ entries: entryWith({ mode: 'never' }) })
    const result = await loginWithBrowserPasswordForAgent(
      t.input({ entryId: 'e1', bot: { kind: 'bot', botId: 'bot-1', name: 'Scout' } }),
      t.deps
    )
    expect(result).toEqual({
      status: 'denied',
      entryId: 'e1',
      detail: expect.stringContaining('Agent use is off for this saved login')
    })
    expect(t.decide).not.toHaveBeenCalled()
    expect(t.vault.getPassword).not.toHaveBeenCalled()
    expect(t.audits[0]).toMatchObject({ entryId: 'e1', approval: 'denied', result: 'denied' })
  })

  it('never: the entry is left out of logins and out of the choice', async () => {
    const t = setup({
      entries: [
        { id: 'e1', origin: ORIGIN, username: 'alice', agentAccess: { mode: 'never' } },
        { id: 'e2', origin: ORIGIN, username: 'bob' }
      ],
      verdict: 'succeeded'
    })
    expect(listBrowserPasswordLoginsForAgent(GUEST_ID, t.deps).entries.map((e) => e.id)).toEqual([
      'e2'
    ])
    const result = await loginWithBrowserPasswordForAgent(t.input(), t.deps)
    expect(result).toEqual({ status: 'signed_in', entryId: 'e2' })
    expect(t.fillRequests).toEqual([
      expect.objectContaining({ username: 'bob', password: passwordOf('e2') })
    ])
    expect(t.vault.markUsed).toHaveBeenCalledWith('e2')
  })

  it('writes one line per call, whatever the result, after a started line when approved', async () => {
    const runs: [Scenario, Partial<BrowserPasswordAgentLoginInput>][] = [
      [{ verdict: 'succeeded' }, {}],
      [{ verdict: 'failed' }, {}],
      [{ decision: { allowed: false, reason: 'declined' } }, {}],
      [{}, { networkTaint: () => 'capture on' }],
      [{ origin: 'https://other.example.test' }, {}],
      [{ entries: entryWith({ mode: 'never' }) }, {}],
      [{ fill: 'challenge' }, {}],
      [{}, { submit: false }]
    ]
    const statuses: string[] = []
    for (const [scenario, over] of runs) {
      resetBrowserPasswordAgentPageGuardsForTests()
      const t = setup(scenario)
      const result = await loginWithBrowserPasswordForAgent(t.input(over), t.deps)
      expect(t.audits.at(-1)?.result).toBe(result.status)
      expect(new Set(t.audits.map((line) => line.useId)).size).toBe(1)
      const lines = JSON.stringify(t.audits)
      expect(lines).not.toContain(SECRET)
      expect(lines).not.toContain('alice')
      statuses.push(t.audits.map((line) => `${line.result}/${line.approval}`).join(' '))
    }
    expect(statuses).toEqual([
      'started/dialog signed_in/dialog',
      'started/dialog failed/dialog',
      'denied/denied',
      'page_tainted/none',
      'no_vault_item/none',
      'denied/denied',
      'started/dialog needs_human/dialog',
      'started/dialog filled/dialog'
    ])
  })

  it('records a call that throws as error, once', async () => {
    const t = setup()
    t.vault.getPassword.mockReturnValueOnce({ ok: false, reason: 'unavailable', message: 'locked' })
    await expect(loginWithBrowserPasswordForAgent(t.input(), t.deps)).rejects.toThrow()
    expect(t.audits.map((line) => line.result)).toEqual(['started', 'error'])
    expect(t.audits[1]).toMatchObject({ entryId: 'e1', approval: 'dialog', result: 'error' })

    const gone = setup()
    gone.deps.resolveGuest = () => null
    await expect(loginWithBrowserPasswordForAgent(gone.input(), gone.deps)).rejects.toThrow()
    expect(gone.audits).toEqual([
      expect.objectContaining({ browserProfileId: null, pageOrigin: null, result: 'error' })
    ])
  })
})
