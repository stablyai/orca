import { expect, it } from 'vitest'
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

it('persists the launch access identity, including an explicitly unverified launch', () => {
  const source = record([])
  const bound = launchedAgentSessionAccount(source, {
    fence: 7,
    launchedAccountHome: agyHome,
    accessAccountId: 'saved-account'
  })
  expect(JSON.parse(JSON.stringify(bound))).toEqual({
    fence: 7,
    accountHome: agyHome,
    accessAccountId: 'saved-account'
  })
  expect(isOptionalAgentSessionLaunchedAccount(bound)).toBe(true)
  expect(
    launchedAgentSessionAccount(source, {
      fence: 8,
      launchedAccountHome: agyHome,
      accessAccountId: null
    })
  ).toMatchObject({ accessAccountId: null })
  expect(isOptionalAgentSessionLaunchedAccount({ ...bound, accessAccountId: 42 })).toBe(false)
  expect(
    launchedAgentSessionAccount(
      { ...source, launchedAccount: bound },
      {
        fence: 9,
        reattached: true,
        accessAccountId: 'new-default'
      }
    )
  ).toMatchObject({ fence: 9, accessAccountId: 'saved-account' })
})

it('names the saved Claude account a managed launch ran on', () => {
  const profile = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/work/home' }
  const started = record([{ handle: { nativeId: 's1' } }])
  expect(
    launchedAgentSessionAccount(started, {
      fence: 6,
      launchedAccountHome: profile,
      accountAcquisition: { recipe: { route: 'managed', accountId: 'work', home: profile.path } }
    })
  ).toEqual({ fence: 6, accountHome: profile, accountId: 'work' })
  expect(
    launchedAgentSessionAccount(started, {
      fence: 7,
      launchedAccountHome: profile,
      accountAcquisition: { recipe: { route: 'system', home: profile.path, configDir: null } }
    })
  ).toEqual({ fence: 7, accountHome: profile })
})

it('keeps the account a reattached agent launched under, whatever the launch resolved now names', () => {
  const lovecast = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/lovecast/home' }
  const selectedNow = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/other/home' }
  const kept = {
    ...record([{ handle: { nativeId: 's1' } }]),
    launchedAccount: { fence: 8, accountHome: lovecast, accountId: 'lovecast' }
  }
  expect(
    launchedAgentSessionAccount(kept, {
      fence: 10,
      launchedAccountHome: selectedNow,
      reattached: true
    })
  ).toEqual({ fence: 10, accountHome: lovecast, accountId: 'lovecast' })
  // No record of its own launch: nothing is claimed, so its limit is charged to no account.
  expect(
    launchedAgentSessionAccount(record([]), {
      fence: 10,
      launchedAccountHome: selectedNow,
      reattached: true
    })
  ).toBeUndefined()
  expect(
    launchedAgentSessionAccount(kept, { fence: 10, launchedAccountHome: selectedNow })
  ).toEqual({ fence: 10, accountHome: selectedNow })
})
