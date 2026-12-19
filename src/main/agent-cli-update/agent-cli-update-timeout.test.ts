import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

// The fake clock moves this far per step, with the real processes answering in between.
const STEP_SECONDS = 5

/**
 * Runs the update through a fake native `claude` whose update is `body`. `released` appears once
 * `releaseAfterSeconds` fake seconds have passed.
 */
async function runFakeUpdater(body: string, releaseAfterSeconds = Infinity) {
  dir = mkdtempSync(join(tmpdir(), 'agent-cli-update-timeout-'))
  const program = join(dir, 'claude')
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
    realPath: program,
    env: { PATH: process.env.PATH ?? '' },
    command: 'claude',
    version: { prefixArgs: [], env: { PATH: process.env.PATH ?? '' } }
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let settled = false
  let seconds = 0
  const run = runAgentCliUpdate('claude', {}).finally(() => {
    settled = true
  })
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(STEP_SECONDS * 1_000)
      seconds += STEP_SECONDS
      if (seconds >= releaseAfterSeconds) {
        writeFileSync(join(dir, 'released'), '')
      }
      expect(settled).toBe(true)
    },
    { timeout: 25_000, interval: 5 }
  )
  const [updater, child] = readFileSync(join(dir, 'pids'), 'utf8').trim().split(' ').map(Number)
  return { result: await run, updater, child }
}

describe('runAgentCliUpdate', () => {
  it.skipIf(process.platform === 'win32')(
    'stops an updater that never exits, with its child, and fails the update',
    async () => {
      const { result, updater, child } = await runFakeUpdater('wait')
      expect(result.ok ? '' : result.output).toContain('without finishing')
      expect(alive(updater)).toBe(false)
      expect(alive(child)).toBe(false)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'settles soon after the updater exits even when a child it left holds its output',
    async () => {
      const { result, child } = await runFakeUpdater('exit 0')
      expect(result.ok ? '' : result.output).toContain('left a process holding its output')
      expect(alive(child)).toBe(false)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'lets a native updater that prints nothing for 20 minutes finish',
    async () => {
      const { result } = await runFakeUpdater(
        [
          'kill $!',
          'echo "Updating to 2.0.0…"',
          'while [ ! -e "${0%/*}/released" ]; do sleep 0.02; done',
          'echo "2.0.0" > "${0%/*}/version"'
        ].join('\n'),
        20 * 60
      )
      expect(result).toEqual({ ok: true })
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'stops an updater that asks the question no one can answer, with its child',
    async () => {
      // What `kilo upgrade` 7.8.0 prints from an install it does not recognise; here in two writes.
      const { result, updater, child } = await runFakeUpdater(
        [
          "printf '%s' '\u001b[?25l│\n◆  Install any'",
          'sleep 0.2',
          "printf '%s' 'ways?\n│  ○ Yes\n│  ● No\n└\n'",
          'wait'
        ].join('\n')
      )
      expect(result.ok ? '' : result.output).toContain("asked a question Quibo can't answer")
      expect(alive(updater)).toBe(false)
      expect(alive(child)).toBe(false)
    },
    30_000
  )
})
