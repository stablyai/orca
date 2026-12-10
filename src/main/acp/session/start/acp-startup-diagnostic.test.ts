import { expect, it } from 'vitest'
import { withAcpStartupDiagnostic } from './acp-startup-diagnostic'
import { DSH_ACP_DIALECT } from '../../acp-dialects/dsh-dialect'
import { GEMINI_ACP_DIALECT } from '../../acp-dialects/gemini-dialect'
import { AcpAgentError, AcpAuthRequiredError } from '../../transport/acp-errors'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'

function startFailure(error: AcpAgentError, stderr: string) {
  withAcpStartupDiagnostic(error, { stderrTail: () => stderr }, DSH_ACP_DIALECT)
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

it("keeps the agent's refusal words when its data adds nothing or something", () => {
  const message =
    'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google'
  const empty = new AcpAuthRequiredError(message, {})
  withAcpStartupDiagnostic(empty, { stderrTail: () => '' }, GEMINI_ACP_DIALECT)
  expect(providerStartupFailureFact(empty).detail?.text).toBe(message)

  const withData = new AcpAgentError(-32603, 'Internal error', { errorName: 'StoreError' })
  withAcpStartupDiagnostic(withData, { stderrTail: () => '' }, GEMINI_ACP_DIALECT)
  const detail = providerStartupFailureFact(withData).detail?.text
  expect(detail).toContain('Internal error')
  expect(detail).toContain('StoreError')
})
