import { expect, it } from 'vitest'
import { denyRpcMethodForCaller } from '../../../callers/rpc-caller-scope'
import { STRUCTURED_AGENT_SESSION_CLAUDE_ACCOUNT_METHODS } from './structured-agent-session-claude-account'

it("keeps the owner's Claude account names off a workspace-tier teammate the class table admits", async () => {
  const [method] = STRUCTURED_AGENT_SESSION_CLAUDE_ACCOUNT_METHODS
  const callerScope = {
    kind: 'bot-share',
    botId: 'b1',
    accountId: 'a1',
    workspaceTier: true
  } as const
  // The table admits chat methods to this tier whatever their share rule, so the handler must refuse.
  expect(denyRpcMethodForCaller(callerScope, method.name, method.permission, method.share)).toBe(
    null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teammate's call reads nothing but its scope; any runtime read throws.
  const context = {
    callerScope,
    get runtime(): never {
      throw new Error('a teammate call must not reach the host')
    }
  } as unknown as Parameters<typeof method.handler>[1]
  await expect(method.handler({ sessionId: 'chat-1' }, context)).resolves.toEqual({
    status: 'none'
  })
})
