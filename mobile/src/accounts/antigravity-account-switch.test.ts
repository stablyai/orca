import { describe, expect, it, vi } from 'vitest'
import { AntigravityAccountSelectParams } from '../../../src/shared/rpc-contract/accounts/antigravity-accounts-params'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { requestAntigravitySelect } from './antigravity-account-switch'

function client() {
  const sendRequest = vi.fn(async (_method: string, _params: unknown) => ({
    id: '1',
    ok: true as const,
    result: { accounts: [], activeAccountId: 'a', selectedAccountId: 'a' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the select reads only sendRequest.
  return { rpc: { sendRequest } as unknown as RpcClient, sendRequest }
}

// The host's select schema is strict, so an older host rejects any field it does not know.
const olderHostSchema = AntigravityAccountSelectParams.omit({ manualSwitchMode: true }).strict()

describe('phone agy account select', () => {
  it('sends the headless mode only to hosts that accept it', async () => {
    const capable = client()
    await requestAntigravitySelect(capable.rpc, 'acct', true)
    const sent = capable.sendRequest.mock.calls[0]?.[1]
    expect(AntigravityAccountSelectParams.parse(sent)).toMatchObject({
      manualSwitchMode: 'headless'
    })

    const older = client()
    await requestAntigravitySelect(older.rpc, 'acct', false)
    expect(olderHostSchema.safeParse(older.sendRequest.mock.calls[0]?.[1]).success).toBe(true)
  })
})
