import { expect, it } from 'vitest'
import { CredentialGatewayLaunchTokens } from './credential-gateway-launch-tokens'

function launch(grantId: string, followsSelected: boolean) {
  return {
    agent: 'claude' as const,
    accountId: 'acct-a',
    environmentId: 'env-vm',
    dispatchId: null,
    grantId,
    peerFingerprint: 'fp',
    mayUseAccounts: ['acct-a'],
    followsSelected
  }
}

it('moves workers on the selected account with a switch and leaves pinned ones', () => {
  const tokens = new CredentialGatewayLaunchTokens()
  const following = tokens.issue(launch('grant-follows-0001', true))
  const pinned = tokens.issue(launch('grant-pinned-00001', false))

  expect(tokens.followSelection('claude', 'acct-b')).toBe(1)

  expect(tokens.resolve(following)).toMatchObject({
    accountId: 'acct-b',
    mayUseAccounts: ['acct-b']
  })
  expect(tokens.resolve(pinned)).toMatchObject({
    accountId: 'acct-a',
    mayUseAccounts: ['acct-a']
  })
})
