import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import { CLAUDE_AGENT_ENDED_ABORT, claudeAgentEndedCanUseTool } from './claude-agent-ended-abort'

it("gives the SDK's abort the agent-ended reason only once Claude's output ended", async () => {
  const stdout = new PassThrough()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the fields the ended check reads.
  const managed = { child: { stdout }, rootVerdict: 'running' } as unknown as ManagedProviderProcess
  const signals: AbortSignal[] = []
  const { canUseTool } = claudeAgentEndedCanUseTool(
    (_tool, _input, { signal }) => {
      signals.push(signal)
      return new Promise(() => {})
    },
    () => managed
  )
  const ask = (): AbortController => {
    const sdk = new AbortController()
    const options: Parameters<CanUseTool>[2] = {
      signal: sdk.signal,
      requestId: 'r',
      toolUseID: 't'
    }
    void canUseTool?.('Bash', {}, options)
    return sdk
  }
  const withdrawn = ask()
  const ended = ask()

  withdrawn.abort()
  stdout.end()
  stdout.resume()
  await once(stdout, 'end')
  ended.abort()

  expect(signals.map((signal) => signal.reason === CLAUDE_AGENT_ENDED_ABORT)).toEqual([false, true])
})
