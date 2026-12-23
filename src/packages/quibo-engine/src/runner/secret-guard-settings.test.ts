import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Exec } from './orca/orca-cli'
import { installSecretGuard, removeSecretGuard } from './secret-guard-settings'

const exec: Exec = async (command, args, cwd) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, encoding: 'utf8' })
  return { code: status ?? 1, stdout, stderr }
}

const theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: 'their-hook' }] }
const own = {
  permissions: { allow: ['Bash(ls)'] },
  hooks: { Stop: [theirs], PreToolUse: [theirs] }
}

describe('the secret guard in a workspace', () => {
  let folder: string
  let file: string
  let warned: ReturnType<typeof vi.spyOn>
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' })

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "guard it's "))
    file = join(folder, '.claude/settings.local.json')
    warned = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => warned.mockRestore())

  it('adds a hook that refuses, stays out of git, and is added once', async () => {
    git('init', '-q')
    await installSecretGuard(exec, folder)
    await installSecretGuard(exec, folder)
    expect(git('status', '--porcelain')).toBe('')
    const entries = read().hooks.PreToolUse
    expect(entries).toHaveLength(1)
    expect('Bash').toMatch(new RegExp(`^(?:${entries[0].matcher})$`))

    const { command } = entries[0].hooks[0]
    const run = (line: string, wanted: string) =>
      spawnSync('sh', ['-c', line], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: wanted } }),
        env: { PATH: process.env.PATH }
      }).status
    expect(run(command, 'env')).toBe(2)
    expect(run(command, 'ls')).toBe(0)
    // A guard that is gone must refuse too.
    expect(run(command.replace('secret-guard.mjs', 'gone.mjs'), 'ls')).toBe(2)
  })

  it("keeps a person's own settings and hooks, and puts them back", async () => {
    mkdirSync(join(folder, '.claude'))
    writeFileSync(file, JSON.stringify(own))
    await installSecretGuard(exec, folder)
    expect(read()).toMatchObject({ permissions: own.permissions, hooks: { Stop: [theirs] } })
    expect(read().hooks.PreToolUse).toEqual([theirs, expect.anything()])
    await removeSecretGuard(folder)
    expect(read()).toEqual(own)
  })

  it('leaves nothing behind where there were no settings', async () => {
    await installSecretGuard(exec, folder)
    expect(existsSync(file)).toBe(true)
    await removeSecretGuard(folder)
    expect(existsSync(file)).toBe(false)
  })

  it('never changes a file it cannot read, one git tracks, or one behind a link', async () => {
    mkdirSync(join(folder, '.claude'))
    writeFileSync(file, '{ broken hunter2')
    await installSecretGuard(exec, folder)
    expect(readFileSync(file, 'utf8')).toBe('{ broken hunter2')
    expect(String(warned.mock.calls)).not.toContain('hunter2')

    writeFileSync(file, '{}')
    git('init', '-q')
    git('add', '-f', '.claude')
    await installSecretGuard(exec, folder)
    expect(readFileSync(file, 'utf8')).toBe('{}')

    const linked = mkdtempSync(join(tmpdir(), 'guard-'))
    symlinkSync(join(folder, '.claude'), join(linked, '.claude'), 'junction')
    await installSecretGuard(exec, linked)
    expect(readFileSync(file, 'utf8')).toBe('{}')
    expect(warned).toHaveBeenCalledTimes(3)
  })
})
