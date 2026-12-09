import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'

const spawnMock = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: spawnMock
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))

import { runHook } from './hooks'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { makeHookTestRepo } from './hooks-test-fixtures'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'

const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  spawnMock.mockReset()
})

// cmd /c reads only up to the first line break, so a multi-line script must reach cmd as a .cmd runner.
function captureWindowsRunner(exitCode: number): { path?: string; text: string } {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const runner: { path?: string; text: string } = { text: '' }
  spawnMock.mockImplementation((command: string) => {
    runner.path = /^"(.+\.cmd)"$/.exec(command)?.[1]
    runner.text = runner.path ? readFileSync(runner.path, 'utf-8') : ''
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: null
    })
    queueMicrotask(() => child.emit('close', exitCode, null))
    return child
  })
  return runner
}

function runArchiveHook(orcaYamlArchive: string, localArchive: string) {
  const repo = makeHookTestRepo({
    commandSourcePolicy: 'run-both',
    scripts: { setup: '', archive: localArchive }
  })
  const hooks = getEffectiveHooksFromConfig(
    repo,
    parseOrcaYaml(`scripts:\n  archive: |\n${orcaYamlArchive.replace(/^/gm, '    ')}\n`)
  )
  return runHook('archive', '/test/worktree', repo, undefined, undefined, {
    hooks: hooks ?? undefined
  })
}

describe('runHook on Windows', () => {
  it('runs every line of a multi-line run-both archive hook', async () => {
    const runner = captureWindowsRunner(0)

    await runArchiveHook('echo stop services\ndocker compose down', 'echo local cleanup')

    for (const line of ['echo stop services', 'docker compose down', 'echo local cleanup']) {
      expect(runner.text).toContain(line)
    }
  })

  it('reports a failing exit code and removes the runner', async () => {
    const runner = captureWindowsRunner(3)

    const result = await runArchiveHook('echo stop services\ndocker compose down', '')

    expect(result).toMatchObject({ success: false, exitCode: 3 })
    expect(runner.path).toMatch(/\.cmd$/)
    await vi.waitFor(() => expect(existsSync(runner.path ?? '')).toBe(false))
  })
})
