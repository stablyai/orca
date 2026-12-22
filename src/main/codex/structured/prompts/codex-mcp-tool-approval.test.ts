import { afterEach, expect, it } from 'vitest'
import { setCodexOrchestrationBridge } from '../../../mcp-servers/orchestration-bridge/orchestration-bridge-slot'
import { codexMcpToolApprovalDecisions } from './codex-mcp-tool-approval'

const asked = { _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'] } }
const decisions = (serverName: string) => codexMcpToolApprovalDecisions({ ...asked, serverName })

afterEach(() => setCodexOrchestrationBridge(null))

const install = (isServing: boolean) =>
  setCodexOrchestrationBridge({
    offers: async () => true,
    serverFor: () => Promise.reject(new Error('unused')),
    isServing: () => isServing,
    revokeSession: () => {}
  })

it('never offers to allow bot messages for the whole session', () => {
  install(true)
  expect(decisions('orca_orchestration')).toEqual(['accept', 'cancel'])
  expect(decisions('docs')).toEqual(['accept', 'acceptForSession', 'cancel'])
})

it("leaves a person's own server of that name as it was while no chat has the bridge", () => {
  const asBefore = ['accept', 'acceptForSession', 'cancel']
  expect(decisions('orca_orchestration')).toEqual(asBefore)
  install(false)
  expect(decisions('orca_orchestration')).toEqual(asBefore)
})
