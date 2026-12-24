import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommandDiscoveryChild } from '../acp/discovery/testing/acp-command-discovery.test-fixture'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import {
  agyUsesApiKey,
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks,
  readyAntigravityHostAcpVersion
} from './antigravity-host-acp'

let connectHandler: ((launch: ProviderProcessLaunch) => CommandDiscoveryChild) | null = null

vi.mock('../acp/process/acp-agent-connection', () => ({
  createAcpAgentConnection: (launch: ProviderProcessLaunch) => {
    if (!connectHandler) {
      throw new Error('Unexpected ACP connection in test')
    }
    return connectHandler(launch)
  }
}))

const tempDirs: string[] = []
afterEach(async () => {
  connectHandler = null
  vi.useRealTimers()
  forgetAntigravityHostAcpChecks()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('reads a BOM-prefixed settings.json without a model provider as no API key', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-api-key-'))
  tempDirs.push(home)
  const settingsDir = join(home, '.gemini', 'antigravity-cli')
  await mkdir(settingsDir, { recursive: true })
  await writeFile(join(settingsDir, 'settings.json'), '\uFEFF{"model":"gemini-3-pro"}')
  expect(await agyUsesApiKey(home)).toBe(false)
})

describe('checkAntigravityHostAcp startup auth retry', () => {
  const initializedReply = {
    protocolVersion: 1,
    agentInfo: { name: 'Antigravity ACP Server', version: '1.5.31' },
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { list: {}, resume: {} },
      _meta: { antigravity: { systemPrompt: { append: true } } }
    }
  }

  async function probeHost() {
    const root = await mkdtemp(join(tmpdir(), 'agy-host-probe-'))
    tempDirs.push(root)
    await mkdir(join(root, '.gemini', 'antigravity-cli'), { recursive: true })
    const command = join(root, 'fake-agy')
    await writeFile(command, 'binary')
    const envToDelete: string[] = []
    return {
      command,
      homePath: root,
      stateDirectory: root,
      env: { HOME: root, USERPROFILE: root },
      envToDelete
    }
  }

  function createCallTracker() {
    let count = 0
    const waiters = new Map<number, PromiseWithResolvers<void>>()
    return {
      get count() {
        return count
      },
      record() {
        count += 1
        waiters.get(count)?.resolve()
      },
      waitFor(n: number) {
        if (count >= n) {
          return Promise.resolve()
        }
        let waiter = waiters.get(n)
        if (!waiter) {
          waiter = Promise.withResolvers<void>()
          waiters.set(n, waiter)
        }
        return waiter.promise
      }
    }
  }

  async function waitUntilRetryArmedOrSettled(
    baselineTimers: number,
    isSettled: () => boolean
  ): Promise<boolean> {
    const deadline = performance.now() + 2_000
    while (!isSettled() && vi.getTimerCount() <= baselineTimers && performance.now() < deadline) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    return vi.getTimerCount() > baselineTimers
  }

  it('retries transient startup -32000 session/list refusals on the open connection and resolves ready', async () => {
    const input = await probeHost()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let spawns = 0
    const calls = createCallTracker()
    let baselineTimers = 0
    let settled = false
    connectHandler = (launch) => {
      spawns += 1
      const child = new CommandDiscoveryChild(launch, {})
      child.agent.on('initialize', (frame) => child.agent.reply(frame, initializedReply))
      child.agent.on('session/list', (frame) => {
        baselineTimers = vi.getTimerCount()
        calls.record()
        if (calls.count <= 2) {
          child.agent.fail(frame, -32000, 'Authentication required')
        } else {
          child.agent.reply(frame, { sessions: [] })
        }
      })
      return child
    }

    const answer = checkAntigravityHostAcp(input, { sessions: true }).finally(() => {
      settled = true
    })
    for (const attempt of [1, 2]) {
      await calls.waitFor(attempt)
      expect(await waitUntilRetryArmedOrSettled(baselineTimers, () => settled)).toBe(true)
      await vi.advanceTimersToNextTimerAsync()
    }

    expect(await answer).toBe('ready')
    expect(spawns).toBe(1)
    expect(calls.count).toBe(3)
    expect(readyAntigravityHostAcpVersion({ command: input.command })).toBe('1.5.31')
  })

  it('returns signedOut after exhausting startup retries on persistent -32000', async () => {
    const input = await probeHost()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let spawns = 0
    const calls = createCallTracker()
    let baselineTimers = 0
    let settled = false
    connectHandler = (launch) => {
      spawns += 1
      const child = new CommandDiscoveryChild(launch, {})
      child.agent.on('initialize', (frame) => child.agent.reply(frame, initializedReply))
      child.agent.on('session/list', (frame) => {
        baselineTimers = vi.getTimerCount()
        calls.record()
        child.agent.fail(frame, -32000, 'Authentication required')
      })
      return child
    }

    const answer = checkAntigravityHostAcp(input, { sessions: true }).finally(() => {
      settled = true
    })
    for (let attempt = 1; attempt <= 10 && !settled; attempt += 1) {
      await calls.waitFor(attempt)
      const armed = await waitUntilRetryArmedOrSettled(baselineTimers, () => settled)
      if (!armed) {
        break
      }
      await vi.advanceTimersToNextTimerAsync()
    }

    expect(await answer).toBe('signedOut')
    expect(spawns).toBe(1)
    expect(calls.count).toBeGreaterThan(1)
  })

  it('short-circuits retries to unanswered when the ACP log records an OAuth network error', async () => {
    const input = await probeHost()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const calls = createCallTracker()
    let baselineTimers = 0
    let settled = false
    connectHandler = (launch) => {
      const geminiDir = launch.args[launch.args.indexOf('--gemini-dir') + 1]!
      const child = new CommandDiscoveryChild(launch, {})
      child.agent.on('initialize', (frame) => child.agent.reply(frame, initializedReply))
      child.agent.on('session/list', (frame) => {
        baselineTimers = vi.getTimerCount()
        calls.record()
        if (calls.count === 2) {
          const logDir = join(geminiDir, 'antigravity-cli', 'log')
          void mkdir(logDir, { recursive: true })
            .then(() =>
              writeFile(
                join(logDir, `acp-server-${child.pid}.log`),
                'Starting ACP server\nkeyringAuth: token validation failed due to network error: dial tcp: no such host\n'
              )
            )
            .then(() => child.agent.fail(frame, -32000, 'Authentication required'))
          return
        }
        child.agent.fail(frame, -32000, 'Authentication required')
      })
      return child
    }

    const answer = checkAntigravityHostAcp(input, { sessions: true }).finally(() => {
      settled = true
    })
    await calls.waitFor(1)
    expect(await waitUntilRetryArmedOrSettled(baselineTimers, () => settled)).toBe(true)
    await vi.advanceTimersToNextTimerAsync()

    expect(await answer).toBe('unanswered')
    expect(calls.count).toBe(2)
  })

  it('returns unanswered without caching signedOut when the process exits during retry backoff', async () => {
    const input = await probeHost()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const calls = createCallTracker()
    let baselineTimers = 0
    let settled = false
    let activeChild: CommandDiscoveryChild | null = null
    connectHandler = (launch) => {
      const child = new CommandDiscoveryChild(launch, {})
      activeChild = child
      child.agent.on('initialize', (frame) => child.agent.reply(frame, initializedReply))
      child.agent.on('session/list', (frame) => {
        baselineTimers = vi.getTimerCount()
        calls.record()
        child.agent.fail(frame, -32000, 'Authentication required')
      })
      return child
    }

    const answer = checkAntigravityHostAcp(input, { sessions: true }).finally(() => {
      settled = true
    })
    await calls.waitFor(1)
    expect(await waitUntilRetryArmedOrSettled(baselineTimers, () => settled)).toBe(true)
    activeChild!.exit()

    expect(await answer).toBe('unanswered')
    expect(calls.count).toBe(1)
  })

  it('aborts pending retry timers immediately when the probe deadline expires', async () => {
    const input = await probeHost()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const calls = createCallTracker()
    let baselineTimers = 0
    let settled = false
    let replyInitialize: (() => void) | null = null
    const initReceived = Promise.withResolvers<void>()
    connectHandler = (launch) => {
      const child = new CommandDiscoveryChild(launch, {})
      child.agent.on('initialize', (frame) => {
        replyInitialize = () => child.agent.reply(frame, initializedReply)
        initReceived.resolve()
      })
      child.agent.on('session/list', (frame) => {
        baselineTimers = vi.getTimerCount()
        calls.record()
        child.agent.fail(frame, -32000, 'Authentication required')
      })
      return child
    }

    const answer = checkAntigravityHostAcp(input, { sessions: true }).finally(() => {
      settled = true
    })
    await initReceived.promise
    // Advance close to the probe deadline before answering initialize so the deadline fires mid-backoff.
    await vi.advanceTimersByTimeAsync(process.platform === 'win32' ? 14_950 : 4_950)
    replyInitialize!()
    await calls.waitFor(1)
    expect(await waitUntilRetryArmedOrSettled(baselineTimers, () => settled)).toBe(true)
    await vi.advanceTimersByTimeAsync(50)

    expect(await answer).toBe('unanswered')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(calls.count).toBe(1)
  })
})
