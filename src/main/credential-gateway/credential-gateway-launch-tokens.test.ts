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

it('keeps a selection change made while a usage-limit fallback was deciding', () => {
  const tokens = new CredentialGatewayLaunchTokens()
  const token = tokens.issue(launch('grant-follows-0002', true))
  const seen = { accountId: 'acct-a', mayUseAccounts: ['acct-a'] }

  tokens.followSelection('claude', 'acct-b')

  expect(tokens.rebindIfUnchanged(token, seen, 'acct-c')).toBe(false)
  expect(tokens.resolve(token)).toMatchObject({ accountId: 'acct-b' })
  expect(
    tokens.rebindIfUnchanged(
      token,
      { ...seen, accountId: 'acct-b', mayUseAccounts: ['acct-b'] },
      'acct-c'
    )
  ).toBe(true)
  expect(tokens.resolve(token)).toMatchObject({ accountId: 'acct-c' })
})
