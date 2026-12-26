import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncCodexGlobalInstructionsIntoManagedHome } from './codex-home-paths'

let root: string
let source: string
let copy: string
let backup: string

const sync = (): void =>
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: join(root, 'system'),
    managedHomePath: join(root, 'managed')
  })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  root = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-'))
  mkdirSync(join(root, 'system'))
  source = join(root, 'system', 'AGENTS.md')
  copy = join(root, 'managed', 'AGENTS.md')
  backup = `${copy}.orca-backup`
  writeFileSync(source, 'global v1\n')
  sync()
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('refreshes an untouched copy without a backup', () => {
  writeFileSync(source, 'global v2\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v2\n')
  expect(existsSync(backup)).toBe(false)
})

it('keeps the edits made in a copy when the source replaces or removes it', () => {
  writeFileSync(copy, 'global v1\nmy rule\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v1\n')
  expect(readFileSync(backup, 'utf-8')).toBe('global v1\nmy rule\n')

  writeFileSync(copy, 'my second rule\n')
  rmSync(source)
  sync()

  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(backup, 'utf-8')).toBe('my second rule\n')
})

it('backs up a differing copy whose marker predates content hashes', () => {
  writeFileSync(
    join(root, 'managed', '.orca-resource-copies', 'AGENTS.md.json'),
    JSON.stringify({ sourcePath: source })
  )
  writeFileSync(copy, 'edited before the update\n')
  sync()

  expect(readFileSync(copy, 'utf-8')).toBe('global v1\n')
  expect(readFileSync(backup, 'utf-8')).toBe('edited before the update\n')
})

it('keeps a folder that replaced the copy', () => {
  rmSync(copy)
  mkdirSync(copy)
  writeFileSync(join(copy, 'mine.md'), 'my rules\n')
  sync()
  rmSync(source)
  sync()

  expect(readFileSync(join(copy, 'mine.md'), 'utf-8')).toBe('my rules\n')
})
