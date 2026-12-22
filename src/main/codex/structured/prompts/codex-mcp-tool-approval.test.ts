import { expect, it } from 'vitest'
import { codexMcpToolApprovalDecisions } from './codex-mcp-tool-approval'

it('never offers to allow bot messages for the whole session', () => {
  const asked = { _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'] } }
  expect(codexMcpToolApprovalDecisions({ ...asked, serverName: 'orca_orchestration' })).toEqual([
    'accept',
    'cancel'
  ])
  expect(codexMcpToolApprovalDecisions({ ...asked, serverName: 'docs' })).toEqual([
    'accept',
    'acceptForSession',
    'cancel'
  ])
})
