import { afterEach, expect, it } from 'vitest'
import { setCodexOrchestrationBridge } from '../../../mcp-servers/orchestration-bridge/orchestration-bridge-slot'
import { codexMcpToolApprovalDecisions } from './codex-mcp-tool-approval'

const asked = { _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'] } }
const decisions = (serverName: string) => codexMcpToolApprovalDecisions({ ...asked, serverName })

afterEach(() => setCodexOrchestrationBridge(null))

it('never offers to allow bot messages for the whole session', () => {
  setCodexOrchestrationBridge({
    offers: () => true,
    serverFor: () => Promise.reject(new Error('unused')),
    revokeSession: () => {}
  })
  expect(decisions('orca_orchestration')).toEqual(['accept', 'cancel'])
  expect(decisions('docs')).toEqual(['accept', 'acceptForSession', 'cancel'])
})

it("leaves a person's own server of that name as it was while the bridge is off", () => {
  expect(decisions('orca_orchestration')).toEqual(['accept', 'acceptForSession', 'cancel'])
})
