import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { deliverDoubaoBotInstructions } from './doubao-bot-instructions'

let root: string
let cwd: string
let file: string
const original = '# Bot home\n'
const launch = (text: string) => deliverDoubaoBotInstructions({ cwd, text }, root)
const read = () => readFile(file, 'utf8')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-doubao-rules-'))
  cwd = join(root, 'bot')
  file = join(cwd, 'AGENTS.md')
  await mkdir(cwd)
  await writeFile(join(cwd, 'bot.json'), '{}')
  await writeFile(file, original)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('leaves unmanaged folders and Git worktrees alone, including stale-looking blocks', async () => {
  const rules = `${original}\n<!-- orca:begin -->\nRepository instructions\n<!-- orca:end -->\n`
  await writeFile(file, rules)
  await expect(
    deliverDoubaoBotInstructions({ cwd, text: 'Bot' }, join(root, 'elsewhere'))
  ).rejects.toThrow('outside Git')
  await writeFile(join(root, '.git'), 'gitdir: /example/worktree')
  const before = await lstat(file)
  expect(await launch('')).toEqual({})
  await expect(launch('Bot')).rejects.toThrow('outside Git')
  expect(await read()).toBe(rules)
  expect((await lstat(file)).mtimeMs).toBe(before.mtimeMs)
  expect((await readdir(cwd)).sort()).toEqual(['AGENTS.md', 'bot.json'])
})

it('holds identical rules until the last release and refuses conflicting chat or worker rules', async () => {
  const [first, second] = await Promise.all([launch('Bot'), launch('Bot')])
  const held = await read()
  expect(held).toContain('<!-- orca:begin -->')
  expect(held).toContain('\nBot\n<!-- orca:end -->')
  await Promise.all([first.release?.(), first.release?.()])
  await expect(launch('Other')).rejects.toThrow('active Doubao session')
  await expect(launch('')).rejects.toThrow('active Doubao session')
  expect(await read()).toBe(held)
  await second.release?.()
  expect(await read()).toBe(original)
})

it('clears crashed rules and reserves a clean home for a worker', async () => {
  await writeFile(file, `${original}\n<!-- orca:begin -->\nStale\n<!-- orca:end -->\n`)
  const worker = await launch('')
  expect(await read()).toBe(original)
  await expect(launch('Bot')).rejects.toThrow('active Doubao session')
  await worker.release?.()
  const chat = await launch('Bot')
  await chat.release?.()
  await chat.release?.()
  expect(await read()).toBe(original)
})

it('rejects a linked AGENTS.md without writing through it or reserving the home', async () => {
  const outside = join(root, 'outside')
  await mkdir(outside)
  const target = join(outside, 'outside.md')
  await writeFile(target, 'Private')
  await rm(file)
  // Windows allows junctions without the privilege required for file symlinks.
  await (process.platform === 'win32' ? symlink(outside, file, 'junction') : symlink(target, file))
  await expect(launch('Bot')).rejects.toThrow('could not write')
  expect(await readFile(target, 'utf8')).toBe('Private')
  await rm(file, { recursive: true })
  const worker = await launch('')
  await worker.release?.()
})
