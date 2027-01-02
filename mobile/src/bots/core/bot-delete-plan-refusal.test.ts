// "Its chats and files stay." is a promise about a delete that can't be undone: only a computer too old to
// know the plan keeps them.
import { expect, it, vi } from 'vitest'
import * as rpc from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { readBotDeletePlan } from './bot-sheet-operations'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const refusedWith = (code: string, message: string) => {
  const client = rpc.createFakeRpcClient()
  client.sendRequest = async () => ({ id: '1', ok: false, error: { code, message } })
  return readBotDeletePlan(client, 'scout')
}

it('reads only the refusals of an older computer as one that keeps the chats', async () => {
  // v1.4.329's words to a phone, and a missing method.
  const older = "Method 'bots.deletePlan' is not available to mobile clients"
  await expect(refusedWith('forbidden', older)).resolves.toBeNull()
  await expect(
    refusedWith('method_not_found', 'Unknown method: bots.deletePlan')
  ).resolves.toBeNull()

  await expect(refusedWith('forbidden', 'Access denied')).rejects.toThrow('Access denied')
})
