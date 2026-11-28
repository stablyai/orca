import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { runGenerationRequest } from './agent-generation-request'
import type { SpawnedSourceControlAgentProcess } from './source-control-text-generation-types'

const SESSION_FLAG = '--no-session-persistence'
const UNKNOWN_SESSION_FLAG = "error: unknown option '--no-session-persistence'"

function closedClaude(stderr: string, code: number, stdout = ''): SpawnedSourceControlAgentProcess {
  const stdin = new PassThrough()
  const stdoutStream = new PassThrough()
  const stderrStream = new PassThrough()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local runner only reads these fields and the close event's exit code; this double is not a real ChildProcess.
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout: stdoutStream,
    stderr: stderrStream,
    pid: 51998,
    exitCode: null,
    signalCode: null,
    kill: () => true,
    leaderExited: Promise.resolve(),
    ready: Promise.resolve(),
    outcomeLost: false
  }) as SpawnedSourceControlAgentProcess
  setImmediate(() => {
    if (stdout) {
      stdoutStream.write(stdout)
    }
    if (stderr) {
      stderrStream.write(stderr)
    }
    child.emit('exit', code, null)
    child.emit('close', code)
  })
  return child
}

describe('runGenerationRequest Claude session persistence', () => {
  it('retries a rejected naming run without --no-session-persistence (#51998)', async () => {
    const seen: string[][] = []
    const result = await runGenerationRequest({
      params: { agentId: 'claude', model: 'sonnet' },
      prompt: 'naming probe',
      target: { kind: 'local', cwd: process.cwd() },
      operation: 'conversation-name',
      spawnAgent: (input) => {
        seen.push(input.args)
        return seen.length === 1
          ? closedClaude(UNKNOWN_SESSION_FLAG, 1)
          : closedClaude('', 0, 'Probe title')
      }
    })

    expect(seen).toHaveLength(2)
    expect(seen[0]).toContain(SESSION_FLAG)
    expect(seen[1]).not.toContain(SESSION_FLAG)
    expect(result).toMatchObject({ success: true, rawOutput: 'Probe title' })
  })
})
