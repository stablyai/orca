import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'

const { findOwnAgentCli } = vi.hoisted(() => ({ findOwnAgentCli: vi.fn() }))

vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli }))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-input-stamp', () => ({
  agentModelCatalogInputStamp: async () => 'launcher'
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-store', () => ({
  agentModelCatalogStore: { expireLaunchScopes: () => {} }
}))
vi.mock('./agent-cli-latest-release', () => ({
  invalidateAgentCliReleaseCache: () => {},
  latestAgentCliRelease: async () => '2.0.0'
}))
vi.mock('./agent-cli-model-requirements', () => ({
  readSplitModelsNeedingCliUpdate: async () => ({ reachable: [], channelLagged: [] }),
  refreshModelRequirementsOnDemand: async () => ({ list: { models: [] }, changed: false })
}))

import { runAgentCliUpdate } from './agent-cli-update-service'

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let dir = ''
afterEach(() => {
  vi.useRealTimers()
  // A failed run must not leave the fake updater behind.
  try {
    readFileSync(join(dir, 'pids'), 'utf8')
      .trim()
      .split(' ')
      .forEach((pid) => alive(Number(pid)) && process.kill(Number(pid), 'SIGKILL'))
  } catch {
    // It never started.
  }
  rmSync(dir, { recursive: true, force: true })
})

/**
 * Runs the update through a fake CLI whose update is `body`; returns the result and fake seconds
 * it took. `released` appears once `releaseAfterSeconds` fake seconds have passed.
 */
async function runFakeUpdater(
  body: string,
  {
    agent = 'claude',
    realPath,
    releaseAfterSeconds,
    waitForTimeoutMs = 25_000
  }: {
    agent?: AgentCliUpdateAgent
    realPath?: string
    releaseAfterSeconds?: number
    waitForTimeoutMs?: number
  } = {}
) {
  dir = mkdtempSync(join(tmpdir(), 'agent-cli-update-timeout-'))
  const program = join(dir, agent)
  writeFileSync(
    program,
    [
      '#!/bin/sh',
      `if [ "$1" = "--version" ]; then cat '${join(dir, 'version')}' 2>/dev/null || echo "1.0.0"; exit 0; fi`,
      // A child that keeps the updater's output open for good.
      `sleep 100000 & echo "$$ $!" > '${join(dir, 'pids')}'`,
      body
    ].join('\n')
  )
  chmodSync(program, 0o755)
  findOwnAgentCli.mockResolvedValue({
    program,
    realPath: realPath ?? program,
    env: { PATH: process.env.PATH ?? '' },
    command: agent,
    version: { prefixArgs: [], env: { PATH: process.env.PATH ?? '' } }
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let settled = false
  let seconds = 0
  const run = runAgentCliUpdate(agent, {}).finally(() => {
    settled = true
  })
  // Steps the fake clock while the real processes answer in between.
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(1_000)
      seconds += 1
      if (seconds === releaseAfterSeconds) {
        writeFileSync(join(dir, 'released'), '')
      }
      expect(settled).toBe(true)
    },
    { timeout: waitForTimeoutMs, interval: 5 }
  )
  const [updater, child] = readFileSync(join(dir, 'pids'), 'utf8').trim().split(' ').map(Number)
  return { result: await run, seconds, updater, child }
}

describe('runAgentCliUpdate', () => {
  it.skipIf(process.platform === 'win32')(
    'stops an updater that goes silent and never exits, and fails the update',
    async () => {
      const { result, seconds, updater, child } = await runFakeUpdater('wait')
      expect(result.ok).toBe(false)
      expect(result.ok ? '' : result.output).toContain('Stopped after 3 minutes without any output')
      expect(seconds).toBeLessThan(4 * 60)
      expect(alive(updater)).toBe(false)
      expect(alive(child)).toBe(false)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'settles soon after the updater exits even when a child it left holds its output',
    async () => {
      const { result, seconds, child } = await runFakeUpdater('exit 0')
      expect(seconds).toBeLessThan(30)
      expect(result.ok ? '' : result.output).toContain('left a process holding its output')
      expect(alive(child)).toBe(false)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'lets an npm install stay silent past the idle stop and finish',
    async () => {
      const { result, seconds } = await runFakeUpdater(
        [
          'kill $!',
          'while [ ! -e "${0%/*}/released" ]; do sleep 0.02; done',
          'echo "2.0.0" > "${0%/*}/version"'
        ].join('\n'),
        {
          realPath: '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
          releaseAfterSeconds: 4 * 60
        }
      )
      expect(result).toEqual({ ok: true })
      expect(seconds).toBeGreaterThan(4 * 60)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'lets a standalone codex self-update download past the idle stop and the hard limit',
    async () => {
      const { result, seconds } = await runFakeUpdater(
        [
          'kill $!',
          'while [ ! -e "${0%/*}/released" ]; do sleep 0.02; done',
          'echo "2.0.0" > "${0%/*}/version"'
        ].join('\n'),
        {
          agent: 'codex',
          realPath: 'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
          releaseAfterSeconds: 11 * 60,
          waitForTimeoutMs: 90_000
        }
      )
      expect(result).toEqual({ ok: true })
      expect(seconds).toBeGreaterThan(10 * 60)
    },
    120_000
  )

  it.skipIf(process.platform === 'win32')(
    'stops a silent self-updater at its download budget',
    async () => {
      const { result, seconds } = await runFakeUpdater('wait', {
        agent: 'antigravity',
        realPath: 'C:\\Users\\a\\AppData\\Local\\agy\\bin\\agy.exe',
        waitForTimeoutMs: 120_000
      })
      expect(result.ok).toBe(false)
      expect(result.ok ? '' : result.output).toContain(
        'Stopped after 30 minutes without finishing.'
      )
      expect(seconds).toBeGreaterThanOrEqual(29 * 60)
    },
    150_000
  )
})
