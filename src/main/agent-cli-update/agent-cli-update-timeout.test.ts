import { performance } from 'node:perf_hooks'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { findOwnAgentCli, readAgentCliVersion } = vi.hoisted(() => ({
  findOwnAgentCli: vi.fn(),
  readAgentCliVersion: vi.fn(async () => ({ version: '1.0.0' }))
}))

vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli }))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({
  readAgentCliVersion
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-input-stamp', () => ({
  agentModelCatalogInputStamp: async () => 'launcher'
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-store', () => ({
  agentModelCatalogStore: { expireLaunchScopes: () => {} }
}))
vi.mock('./agent-cli-latest-release', () => ({ latestAgentCliRelease: async () => '2.0.0' }))
vi.mock('./agent-cli-model-requirements', () => ({ readModelsNeedingCliUpdate: async () => [] }))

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

/** Runs the update through a fake `copilot` whose update is `body`; returns the result and fake seconds it took. */
async function runFakeUpdater(body: string, childOutput = '', observeDrain = false) {
  dir = mkdtempSync(join(tmpdir(), 'agent-cli-update-timeout-'))
  const program = join(dir, 'copilot')
  writeFileSync(
    program,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "1.0.0"; exit 0; fi',
      // A child that keeps the updater's output open for good.
      `sleep 100000 ${childOutput} & echo "$$ $!" > '${join(dir, 'pids')}'`,
      body
    ].join('\n')
  )
  chmodSync(program, 0o755)
  findOwnAgentCli.mockResolvedValue({
    program,
    realPath: program,
    env: { PATH: process.env.PATH ?? '' },
    command: 'copilot',
    version: { prefixArgs: [], env: { PATH: process.env.PATH ?? '' } }
  })
  if (observeDrain) {
    const started = performance.now()
    const result = await runAgentCliUpdate('copilot', {})
    const [updater, child] = readFileSync(join(dir, 'pids'), 'utf8').trim().split(' ').map(Number)
    return { result, seconds: (performance.now() - started) / 1_000, updater, child }
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let settled = false
  let seconds = 0
  const run = runAgentCliUpdate('copilot', {}).finally(() => {
    settled = true
  })
  const pidFile = join(dir, 'pids')
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10_000 })
  // Steps the fake clock while the real processes answer in between.
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(1_000)
      seconds += 1
      expect(settled).toBe(true)
    },
    { timeout: 25_000, interval: 5 }
  )
  const [updater, child] = readFileSync(pidFile, 'utf8').trim().split(' ').map(Number)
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
      const { result, seconds, child } = await runFakeUpdater('exit 0', '', true)
      expect(seconds).toBeGreaterThanOrEqual(4.9)
      expect(seconds).toBeLessThan(9)
      expect(result).not.toHaveProperty('blocked')
      expect(result.ok ? '' : result.output).toContain('left a process holding its output')
      expect(alive(child)).toBe(false)
    },
    30_000
  )
  it.skipIf(process.platform === 'win32')(
    'stops a Copilot child even when it no longer holds the updater pipes',
    async () => {
      const { result, child } = await runFakeUpdater('exit 0', '>/dev/null 2>&1')
      expect(result).toMatchObject({ ok: false })
      expect(alive(child)).toBe(false)
    },
    30_000
  )
  it.skipIf(process.platform === 'win32')(
    'blocks a target-version updater with a detached inherited pipe and closes its read end',
    async () => {
      dir = mkdtempSync(join(tmpdir(), 'agent-cli-update-detached-'))
      const program = join(dir, 'copilot')
      const stamp = join(dir, 'version')
      const closed = join(dir, 'pipe-closed')
      const helper = [
        'const fs = require("node:fs")',
        'setInterval(() => {',
        '  try { fs.writeSync(1, ".") } catch {',
        '    fs.writeFileSync(process.argv[1], "closed"); process.exit(0)',
        '  }',
        '}, 150)'
      ].join('\n')
      writeFileSync(
        program,
        [
          `#!${process.execPath}`,
          'const { spawn } = require("node:child_process")',
          'const fs = require("node:fs")',
          `const child = spawn(process.execPath, ["-e", ${JSON.stringify(helper)}, ${JSON.stringify(closed)}], {`,
          '  detached: true, stdio: ["ignore", "inherit", "inherit"]',
          '})',
          `fs.writeFileSync(${JSON.stringify(join(dir, 'pids'))}, String(process.pid) + " " + String(child.pid))`,
          `fs.writeFileSync(${JSON.stringify(stamp)}, "2.0.0")`,
          'child.unref()'
        ].join('\n'),
        { mode: 0o755 }
      )
      readAgentCliVersion.mockImplementation(async () => ({
        version: existsSync(stamp) ? readFileSync(stamp, 'utf8') : '1.0.0'
      }))
      findOwnAgentCli.mockResolvedValue({
        program,
        realPath: program,
        env: {},
        command: 'copilot',
        version: { prefixArgs: [], env: {} }
      })
      try {
        const started = performance.now()
        const result = await runAgentCliUpdate('copilot', {})
        const elapsed = performance.now() - started
        expect(readFileSync(stamp, 'utf8')).toBe('2.0.0')
        expect(result).toMatchObject({ ok: false, blocked: true })
        expect(elapsed).toBeGreaterThanOrEqual(4_900)
        expect(elapsed).toBeLessThan(9_000)
        await vi.waitFor(() => expect(existsSync(closed)).toBe(true), { timeout: 3_000 })
      } finally {
        readAgentCliVersion.mockImplementation(async () => ({ version: '1.0.0' }))
      }
    },
    20_000
  )
})
