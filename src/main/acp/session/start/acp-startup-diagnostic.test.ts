import { expect, it } from 'vitest'
import { withAcpStartupDiagnostic } from './acp-startup-diagnostic'
import { CURSOR_ACP_DIALECT } from '../../acp-dialects/cursor-dialect'
import { DSH_ACP_DIALECT } from '../../acp-dialects/dsh-dialect'
import { AcpAgentError } from '../../transport/acp-errors'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'

function startFailure(error: AcpAgentError, stderr: string, dialect = DSH_ACP_DIALECT) {
  withAcpStartupDiagnostic(error, { stderrTail: () => stderr }, dialect)
  return providerStartupFailureFact(error)
}

it('blames the MCP server DSH rejected the start for, never one its stderr warned about', () => {
  const rejected = new AcpAgentError(-32603, 'Internal error', {
    details: 'mcp-client(feishu-docs): initial connection or tool synchronization failed'
  })
  expect(startFailure(rejected, '').failedMcpServer).toBe('feishu-docs')

  const unrelated = new AcpAgentError(-32603, 'Internal error: session store unavailable')
  const warned = startFailure(
    unrelated,
    'mcp-client(calendar): connection attempt failed: ECONNREFUSED'
  )
  expect(warned.failedMcpServer).toBeUndefined()
  expect(warned.detail?.text).toContain('mcp-client(calendar)')
})

it("keeps the agent's message when its rejection data carries only metadata", () => {
  const refused = new AcpAgentError(-32603, 'Workspace not trusted', {
    workspacePath: 'D:\\Projects\\AI'
  })
  const text = startFailure(refused, '', CURSOR_ACP_DIALECT).detail?.text
  expect(text).toContain('Workspace not trusted')
  expect(text).toContain('workspacePath')
})
