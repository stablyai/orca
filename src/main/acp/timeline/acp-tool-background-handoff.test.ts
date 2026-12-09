import { expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpToolBackgroundHandoff } from './acp-tool-background-handoff'

function settleFailedCommand(output: string): string | undefined {
  const input = { command: 'pnpm test' }
  const handoff = new AcpToolBackgroundHandoff()
  handoff.handoff('call-1', { kind: 'tool-call', name: 'bash', input, state: 'running' }, input, {})
  return handoff.update(
    { toolCallId: 'call-1', status: 'failed' },
    GENERIC_ACP_DIALECT,
    1_000,
    () => output
  )?.error
}

it('marks a cut report so its kept tail does not pass for the whole output', () => {
  const output = `Error: upstream rejected the request\n${'    at frame (src/tool.ts:12:5)\n'.repeat(400)}FAIL_MARKER`
  const error = settleFailedCommand(output) ?? ''

  expect(error.length).toBeLessThan(output.length)
  expect(error.startsWith('…')).toBe(true)
  expect(output.endsWith(error.slice(1))).toBe(true)
  expect(settleFailedCommand('FAIL_MARKER')).toBe('FAIL_MARKER')
})
