import { expect, it } from 'vitest'
import { hostAccountIdentities } from './host-account-identities'

it('reports a plain claude login on a host with no Orca-managed accounts', () => {
  const snapshot = {
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null }
  }

  expect(hostAccountIdentities(snapshot, () => 'Plain@Example.com ')).toEqual({
    identities: [
      {
        agent: 'claude',
        key: 'f028c1b0e5859cbcb9834f1ad3d1ca1d70d285b2e7b9619020e22ee4632ea5e2',
        source: 'system',
        selected: true
      }
    ]
  })
})
