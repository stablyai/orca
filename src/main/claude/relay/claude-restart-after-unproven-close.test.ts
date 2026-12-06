import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/app-provider-relays'
import { openTestDaemonOwnershipJournal } from '../../provider-relay/daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from '../../provider-relay/provider-relay-ended-unproven-run.test-fixture'
import { createClaudeCodeProcessSpawn } from '../child-process/claude-agent-sdk-process-spawn'
import { openKeptClaudeAgentConnection } from './claude-kept-agent-connection'

const CLAUDE = '/usr/bin/claude'
const USER_LINE = '{"type":"user"}\n'

type EndedRun = Awaited<ReturnType<typeof endedUnprovenRun>>

let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>>

beforeEach(async () => {
  journal = await openTestDaemonOwnershipJournal()
})

afterEach(async () => {
  await cleanupEndedUnprovenRuns()
  await journal.remove()
})

/** A send's first step: the chat opens the agent its last run kept, if any. */
const openKept = (run: EndedRun) =>
  openKeptClaudeAgentConnection(run.chatKey, {
    pathToClaudeCodeExecutable: CLAUDE,
    cwd: run.dir,
    options: {}
  })

/** Its second: the SDK's spawn hook starts the agent, and the SDK writes the message at once. */
function spawnWithMessage(run: EndedRun) {
  const spawner = createClaudeCodeProcessSpawn(undefined, process.platform, {
    pathToClaudeCodeExecutable: CLAUDE,
    relayChatKey: run.chatKey
  })
  const child = spawner.spawn({
    command: CLAUDE,
    args: ['--output-format', 'stream-json'],
    cwd: run.dir,
    env: {},
    signal: new AbortController().signal
  })
  // The SDK listens for both; a refused launch fails the stand-in and the write.
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  const written = new Promise<Error | null>((resolve) => {
    child.stdin.write(USER_LINE, (error) => resolve(error ?? null))
  })
  return { spawner, written }
}

const describeUnix = process.platform === 'win32' ? describe.skip : describe

describeUnix('a Claude chat whose daemon can never prove its ended agent closed', () => {
  it('sends its message to a new agent once the old agent and its group are proven gone', async () => {
    await journal.publish()
    const run = await endedUnprovenRun('claude-send', goneAgent())

    await expect(openKept(run)).resolves.toBeNull()
    const { spawner, written } = spawnWithMessage(run)
    await spawner.bound
    expect(spawner.relayed).toBe(true)
    await expect(written).resolves.toBeNull()

    // The message reached the agent the daemon just started and never the ended one.
    expect(run.inputs).toHaveLength(2)
    const [endedInput, startedInput] = run.inputs
    const taken: string[] = []
    endedInput.on('data', () => taken.push('ended agent'))
    startedInput.on('data', (chunk: Buffer) => taken.push(chunk.toString('utf8')))
    await vi.waitFor(() => expect(taken.join('')).toBe(USER_LINE))
    await spawner.managed?.close()
  })

  it('still refuses the send when nothing shows the daemon lists agents by their own pid', async () => {
    const run = await endedUnprovenRun('claude-unowned', goneAgent())
    run.calls.length = 0

    await expect(openKept(run)).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    const { spawner, written } = spawnWithMessage(run)
    await expect(spawner.bound).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    await expect(written).resolves.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(run.calls).not.toContain('relaySpawn')
    expect(run.inputs).toHaveLength(1)
  })
})
