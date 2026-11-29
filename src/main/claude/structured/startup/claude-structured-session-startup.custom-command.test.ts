import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  openClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnection
} from '../../claude-stream-json-connection'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import * as providerSpawn from '../../../provider-process/provider-process-spawn'
import { createFakeSpawnedChild } from '../../../../shared/__fixtures__/fake-spawned-child'
import { createClaudeInitProof } from './claude-structured-init-proof'
import { readClaudeStartupFacts } from './claude-structured-session-startup'
import { createClaudeStartupOutcome } from './claude-structured-startup-outcome'

const dirs: string[] = []
const connections: ClaudeStreamJsonConnection[] = []

afterEach(async () => {
  for (const connection of connections.splice(0)) {
    await connection.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

// A published start whose initialize the SDK rejects as soon as the child exits, before its pipes
// reach EOF: the verdict that names the custom Command must still be the start's first cause.
async function publishedStart(lateStderr?: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'claude-custom-command-'))
  dirs.push(cwd)
  const child = createFakeSpawnedChild(9_999_998)
  vi.spyOn(providerSpawn, 'spawnProviderProcess').mockReturnValue(child)
  const real = await openClaudeStreamJsonConnection({
    pathToClaudeCodeExecutable: join(cwd, 'cc'),
    customCommand: 'cc',
    options: {
      ...CLAUDE_STRUCTURED_BASE_OPTIONS,
      sessionId: '0f4c8a52-1d43-4f8e-9b7a-2c51e9d3a6b1'
    },
    cwd,
    env: { PATH: process.env.PATH ?? '' }
  })
  connections.push(real)
  await real.spawned
  expect(real.pid).toBe(9_999_998)
  const rejected = Promise.withResolvers<never>()
  void rejected.promise.catch(() => {})
  // The real connection, except that the SDK rejects its initialize.
  const connection = new Proxy(real, {
    get: (target, key, receiver) =>
      key === 'initializationResult' ? () => rejected.promise : Reflect.get(target, key, receiver)
  })
  const startup = createClaudeStartupOutcome()
  const facts = readClaudeStartupFacts({
    connection,
    initProof: createClaudeInitProof(),
    sessionId: 'chat',
    providerSessionId: 'provider',
    resumesTranscript: false,
    requestTimeoutMs: undefined,
    emit: () => {}
  })
  const settled = startup.race(facts, new AbortController().signal).then(
    () => undefined,
    (error: unknown) => error
  )
  child.stderr.write("clang: error: unknown argument: '--output-format'\n")
  child.emit('exit', 1, null)
  rejected.reject(new Error('Query closed before response received'))
  // The pipes drain only after the rejected initialize has reached the drained verdict's wait.
  await new Promise((resolve) => setTimeout(resolve, 0))
  if (lateStderr) {
    child.stderr.write(lateStderr)
  }
  child.stdout.end()
  child.stderr.end()
  child.emit('close', 1, null)
  return settled
}

describe('a published custom Command start whose initialize is rejected before its pipes drain', () => {
  it('settles on the named Command with its stderr, not a generic start failure', async () => {
    const fact = providerStartupFailureFact(await publishedStart())
    expect(fact).toMatchObject({ kind: 'agentCommandExited', agentCommand: 'cc' })
    expect(fact.detail?.text).toContain("clang: error: unknown argument: '--output-format'")
  })

  it('keeps a typed refusal the Command printed after initialize was rejected', async () => {
    const error = await publishedStart('--dangerously-skip-permissions cannot be used with root\n')
    expect(providerStartupFailureFact(error).kind).toBe('fullAccessAsRoot')
  })
})
