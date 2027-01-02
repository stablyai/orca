import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { McpServer } from '../../generated/acp-protocol.generated'
import { AcpAgentError } from '../../transport/acp-errors'
import { openAcpSessionWithMcpCommands } from './acp-mcp-command-refusal'

const REFUSAL = 'Invalid params: MCP command must be an absolute executable path.'
const found: McpServer = { name: 'found', command: 'custom-mcp-tool', args: ['--stdio'], env: [] }
const missing: McpServer = { name: 'missing', command: 'orca-no-such-tool', args: [], env: [] }

let dir: string
let toolPath: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-acp-mcp-command-'))
  const windows = process.platform === 'win32'
  toolPath = join(dir, windows ? 'custom-mcp-tool.cmd' : 'custom-mcp-tool')
  writeFileSync(toolPath, windows ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Opens against an agent that answers each attempt with the next of `answers`. */
async function open(answers: (Error | null)[], absoluteMcpCommands?: true | 'when-refused') {
  const sent: McpServer[][] = []
  const error = await openAcpSessionWithMcpCommands(
    {
      spec: { absoluteMcpCommands },
      mcpServers: [found, missing],
      env: { PATH: dir, HOME: dir, USERPROFILE: dir },
      envToDelete: []
    },
    dir,
    async (servers) => {
      const answer = answers[sent.length]
      sent.push(servers)
      if (answer) {
        throw answer
      }
    }
  ).then(
    () => null,
    (caught: unknown) => caught
  )
  return { sent, error }
}

it('leaves bare MCP commands to an agent that accepts them, so a wrapped agent finds its own', async () => {
  expect(await open([null], 'when-refused')).toEqual({ sent: [[found, missing]], error: null })
})

it('opens once more with absolute paths after the agent refused a bare MCP command', async () => {
  const absolute = [{ ...found, command: toolPath }]
  const refusal = new AcpAgentError(-32602, REFUSAL)
  expect(await open([refusal, null], 'when-refused')).toEqual({
    sent: [[found, missing], absolute],
    error: null
  })
  const again = new AcpAgentError(-32602, REFUSAL)
  const twice = await open([refusal, again], 'when-refused')
  expect(twice.sent).toHaveLength(2)
  expect(twice.error).toBe(again)
})

it('never opens again after any other failure', async () => {
  for (const failure of [
    new AcpAgentError(-32602, 'Invalid params: Only stdio MCP servers are supported.'),
    new AcpAgentError(-32602, 'Invalid params: cwd must be an absolute path.'),
    new AcpAgentError(-32603, REFUSAL),
    new Error(REFUSAL)
  ]) {
    const { sent, error } = await open([failure], 'when-refused')
    expect(sent).toHaveLength(1)
    expect(error).toBe(failure)
  }
  expect((await open([new AcpAgentError(-32602, REFUSAL)])).sent).toHaveLength(1)
})
