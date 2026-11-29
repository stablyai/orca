import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { launchedAgentSessionAccount, withMovedAccountHome } from './agent-session-owner-proof'
import { isOptionalAgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const agyHome = { variable: 'GEMINI_HOME', path: '/home/u/.gemini' }
const orcaHome = { variable: 'GEMINI_HOME', path: '/data/antigravity-agy-chat' }

function record(providerHandleChain: unknown[]): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the two fields the rule reads matter here.
  return { accountHome: agyHome, providerHandleChain } as unknown as AgentSessionRecord
}

it('moves only a chat with no conversation yet; one with history stays where it lives', () => {
  const fresh = record([])
  expect(withMovedAccountHome(fresh, fresh, orcaHome).accountHome).toEqual(orcaHome)
  const started = record([{ handle: { nativeId: 's1' } }])
  expect(withMovedAccountHome(started, started, orcaHome).accountHome).toEqual(agyHome)
  expect(withMovedAccountHome(fresh, fresh, undefined).accountHome).toEqual(agyHome)
})

it('keeps the saved account a launch ran on, in the home it ran in, as a record reads it back', () => {
  const started = record([{ handle: { nativeId: 's1' } }])
  const launched = launchedAgentSessionAccount(started, { fence: 3, launchedAccountId: 'work' })
  expect(launched).toEqual({ fence: 3, accountHome: agyHome, accountId: 'work' })
  const fresh = record([])
  expect(
    launchedAgentSessionAccount(fresh, {
      fence: 4,
      launchedAccountId: 'work',
      movedAccountHome: orcaHome
    })
  ).toEqual({ fence: 4, accountHome: orcaHome, accountId: 'work' })
  expect(isOptionalAgentSessionLaunchedAccount(JSON.parse(JSON.stringify(launched)))).toBe(true)
  // Neither a home nor a saved account: nothing is claimed about where this fence ran.
  expect(launchedAgentSessionAccount(started, { fence: 5 })).toBeUndefined()
})

describe('a launch that resumes history under another account', () => {
  const codexA = { variable: 'CODEX_HOME', path: '/home/u/.codex-a' }
  const codexB = { variable: 'CODEX_HOME', path: '/home/u/.codex-b' }
  const withLaunch = (
    providerHandleChain: unknown[],
    launchedAccount: AgentSessionRecord['launchedAccount']
  ): AgentSessionRecord => ({ ...record(providerHandleChain), launchedAccount })

  it('is flagged when the home or the saved account differs from the launch before it', () => {
    const started = withLaunch([{ handle: { nativeId: 't1' } }], { fence: 2, accountHome: codexA })
    expect(launchedAgentSessionAccount(started, { fence: 3, launchedAccountHome: codexB })).toEqual(
      { fence: 3, accountHome: codexB, accountChanged: true }
    )
    const agy = withLaunch([{ handle: { nativeId: 's1' } }], {
      fence: 2,
      accountHome: agyHome,
      accountId: 'personal'
    })
    expect(
      launchedAgentSessionAccount(agy, { fence: 3, launchedAccountId: 'work' })?.accountChanged
    ).toBe(true)
    const flagged = launchedAgentSessionAccount(started, { fence: 3, launchedAccountHome: codexB })
    expect(isOptionalAgentSessionLaunchedAccount(JSON.parse(JSON.stringify(flagged)))).toBe(true)
  })

  it('records a proven same account, and leaves a first launch or a fresh chat unknown', () => {
    const started = withLaunch([{ handle: { nativeId: 't1' } }], { fence: 2, accountHome: codexA })
    expect(launchedAgentSessionAccount(started, { fence: 3, launchedAccountHome: codexA })).toEqual(
      { fence: 3, accountHome: codexA, accountChanged: false }
    )
    const firstLaunch = withLaunch([{ handle: { nativeId: 't1' } }], undefined)
    expect(
      launchedAgentSessionAccount(firstLaunch, { fence: 3, launchedAccountHome: codexB })
        ?.accountChanged
    ).toBeUndefined()
    const fresh = withLaunch([], { fence: 2, accountHome: codexA })
    expect(
      launchedAgentSessionAccount(fresh, { fence: 3, launchedAccountHome: codexB })?.accountChanged
    ).toBeUndefined()
  })

  it('leaves it unknown when only one launch names its saved account', () => {
    const named = withLaunch([{ handle: { nativeId: 's1' } }], {
      fence: 2,
      accountHome: agyHome,
      accountId: 'personal'
    })
    const unnamed = launchedAgentSessionAccount(named, {
      fence: 3,
      launchedAccountHome: agyHome
    })
    expect(unnamed).toEqual({ fence: 3, accountHome: agyHome })
    expect(isOptionalAgentSessionLaunchedAccount(JSON.parse(JSON.stringify(unnamed)))).toBe(true)
  })

  it('keeps the flag when the same runtime is proved again', () => {
    const proved = withLaunch([{ handle: { nativeId: 't1' } }], {
      fence: 3,
      accountHome: codexB,
      accountChanged: true
    })
    expect(
      launchedAgentSessionAccount(proved, { fence: 3, launchedAccountHome: codexB })?.accountChanged
    ).toBe(true)
  })

  it('rejects a malformed flag on read', () => {
    expect(
      isOptionalAgentSessionLaunchedAccount({
        fence: 1,
        accountHome: codexA,
        accountChanged: 'yes'
      })
    ).toBe(false)
  })
})
