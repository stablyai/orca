import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import { providerExecutableMissing } from '../provider-process/provider-executable-missing'
import * as supervisor from '../provider-process/provider-process-supervisor'
import * as exitProof from './child-process/claude-agent-sdk-exit-proof'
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

// The test runner can run without the native supervisor.
function spawnWithoutNativeSupervisor(supervised = true) {
  const createSpec = supervisor.createProviderSpawnSpec
  return vi
    .spyOn(supervisor, 'createProviderSpawnSpec')
    .mockImplementationOnce((launch, env, platform, options) =>
      createSpec(launch, env, supervised ? platform : 'win32', { ...options, scriptOwner: true })
    )
}

it('delivers a paused Claude result before exit retires the chat', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-claude-result-'))
  const spawn = spawnWithoutNativeSupervisor()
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

it('keeps the exit of a program whose input breaks just before it exits', async () => {
  const refuse = `process.stdin.resume().on('end', () =>
    process.stderr.write('Permission denied (publickey)\\n', () => process.exit(255)))`
  const spawn = spawnWithoutNativeSupervisor(false)
  let child: ChildProcess | undefined
  const reaper = vi.spyOn(exitProof, 'createClaudeChildTreeReaper').mockReturnValue({
    capture: async () => {},
    reap: async () => {
      child?.kill('SIGKILL')
      return 'exited'
    },
    treeVerdict: 'exited',
    forcedReapAttempted: false
  })
  try {
    const connection = await openClaudeStreamJsonConnection(
      {
        cwd: tmpdir(),
        pathToClaudeCodeExecutable: process.execPath,
        prefixArgs: ['-e', refuse, '--'],
        options: {}
      },
      {},
      (spec) => (child = spawnProcess(spec))
    )
    child?.stdin?.destroy(new Error('write EPIPE'))
    const text = providerDiagnosticOf(await connection.exited)?.text
    expect(text).toContain('(code 255)')
    expect(text).toContain('Permission denied (publickey)')
    await connection.close()
  } finally {
    reaper.mockRestore()
    spawn.mockRestore()
  }
})

it('settles the exit of a program that is missing', async () => {
  const spawn = spawnWithoutNativeSupervisor(false)
  try {
    const connection = await openClaudeStreamJsonConnection({
      cwd: tmpdir(),
      pathToClaudeCodeExecutable: join(tmpdir(), 'orca-missing-claude'),
      options: {}
    })
    expect(providerExecutableMissing(await connection.exited)).toBe(true)
    await connection.close()
  } finally {
    spawn.mockRestore()
  }
})
