import { expect, test } from 'vitest'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'

test('a phone can read server usage without moving its desktop account controls', () => {
  expect(MOBILE_RPC_METHOD_ROUTES.get('accounts.list')).toBe('execution-host')
  for (const method of [
    'accounts.subscribe',
    'accounts.selectCodex',
    'accounts.selectClaude',
    'accounts.hostSignInStart',
    'accounts.consumeCodexResetCredit'
  ]) {
    expect(MOBILE_RPC_METHOD_ROUTES.get(method)).toBe('paired-desktop')
  }
})
