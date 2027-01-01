import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as supervisor from '../provider-process/provider-process-supervisor'
import { openClaudeStreamJsonConnection } from './claude-stream-json-connection'

// A local CLI that answers the SDK's controls and exits after writing the user's result.
const CLI = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { type, request_id } = JSON.parse(line)
    if (type === 'control_request') {
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: {} } }))
    } else if (type === 'user') {
      const result = { type: 'result', subtype: 'success', result: 'finished', is_error: false }
      process.stdout.write(JSON.stringify(result) + '\\n', () => process.exit(0))
    }
  })
`

it('delivers a paused Claude result before exit retires the chat', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-claude-result-'))
  // The test runner can run without the native supervisor.
  const createSpec = supervisor.createProviderSpawnSpec
  const spawn = vi
    .spyOn(supervisor, 'createProviderSpawnSpec')
    .mockImplementationOnce((launch, env, platform, options) =>
      createSpec(launch, env, platform, { ...options, scriptOwner: true })
    )
  const received: string[] = []
  const childEnded = Promise.withResolvers<void>()
  try {
    const connection = await openClaudeStreamJsonConnection(
      {
        cwd,
        pathToClaudeCodeExecutable: process.execPath,
        prefixArgs: ['-e', CLI, '--'],
        env: { HOME: cwd, CLAUDE_CONFIG_DIR: cwd },
        options: {}
      },
      {
        onMessage: (message) => {
          if (message.type === 'result') {
            received.push(String(message.result))
          }
        },
        onFault: () => childEnded.resolve(),
        onExit: () => received.push('exit')
      }
    )
    try {
      await connection.initializationResult()
      // Hold the reader like a full journal, until the child has already exited.
      connection.pauseReading?.()
      await connection.send({
        type: 'user',
        message: { role: 'user', content: 'hello' },
        parent_tool_use_id: null,
        session_id: 'test'
      })
      await childEnded.promise
      connection.resumeReading?.()
      await connection.exited
      expect(received).toEqual(['finished', 'exit'])
    } finally {
      await connection.close()
    }
  } finally {
    spawn.mockRestore()
    await rm(cwd, { recursive: true, force: true })
  }
})
