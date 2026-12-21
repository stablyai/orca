import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Exec } from './orca-cli'
import { prepareDependencies } from './workspace-dependencies'

let root: string
let main: string
let workspace: string

/** Stands in for pnpm: like the real one, it writes through whatever node_modules is. */
const exec: Exec = async (_program, _args, cwd) => {
  await mkdir(join(cwd!, 'node_modules'), { recursive: true })
  await writeFile(join(cwd!, 'node_modules', 'owner'), 'worktree')
  return { code: 0, stdout: '' }
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  root = await mkdtemp(join(tmpdir(), 'workspace-dependencies-'))
  main = join(root, 'main')
  workspace = join(root, 'worktree')
  await mkdir(join(main, 'node_modules'), { recursive: true })
  await writeFile(join(main, 'node_modules', 'owner'), 'main')
  await mkdir(workspace)
  await writeFile(join(workspace, 'package.json'), '{}')
  await writeFile(join(workspace, 'pnpm-lock.yaml'), '')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.each(['always', 'if-missing'] as const)(
  'installs beside a linked checkout, never through the link (%s)',
  async (install) => {
    await symlink(join(main, 'node_modules'), join(workspace, 'node_modules'), 'junction')
    await prepareDependencies(exec, workspace, install)
    expect((await lstat(join(workspace, 'node_modules'))).isSymbolicLink()).toBe(false)
    expect(await readFile(join(workspace, 'node_modules', 'owner'), 'utf8')).toBe('worktree')
    expect(await readFile(join(main, 'node_modules', 'owner'), 'utf8')).toBe('main')
  }
)
