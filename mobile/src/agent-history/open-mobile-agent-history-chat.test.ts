import { expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { openMobileAgentHistoryChat } from './open-mobile-agent-history-chat'

it("never resumes a group member's row in a terminal, even on a host too old to list groups", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening a history row only calls sendRequest, getState, getGeneration, and onStateChange.
  const client = {
    sendRequest: async () => ({ ok: false, error: { code: 'method_not_found', message: 'no' } }),
    getState: () => 'connected',
    getGeneration: () => 1,
    onStateChange: () => () => {}
  } as unknown as RpcClient
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening a history row reads only agent and structuredSession off it.
  const session = {
    agent: 'claude',
    structuredSession: { sessionId: 'bot-group-member-1', workspaceId: 'folder:bot-home' }
  } as unknown as AiVaultSession
  const opened = vi.fn()
  const failed = vi.fn()

  // `false` would hand the row to the terminal resume.
  await expect(
    openMobileAgentHistoryChat({
      client,
      session,
      hostId: 'host-1',
      assertCurrentOwner: () => {},
      opened,
      failed
    })
  ).resolves.toBe(true)
  expect(failed).toHaveBeenCalledWith('unsupported', undefined)
  expect(opened).not.toHaveBeenCalled()
})
