import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as RetryFileOperations from '#shared/file-write/windows-retry-file-operations'
import { dropClaudeConfigServers } from './claude-config-server-drop'

/** What another program does between the read and the replace. */
let meanwhile: () => void = () => {}
vi.mock('#shared/file-write/windows-retry-file-operations', async (importOriginal) => {
  const actual = await importOriginal<typeof RetryFileOperations>()
  return {
    ...actual,
    renameFileWithWindowsRetry: (...args: Parameters<typeof actual.renameFileWithWindowsRetry>) => {
      meanwhile()
      return actual.renameFileWithWindowsRetry(...args)
    }
  }
})

const config = (orca: object, saved: unknown) =>
  JSON.stringify({ saved, projects: { '/bot': { mcpServers: { mine: {}, ...orca } } } })
let folder: string
let file: string
const drop = () =>
  dropClaudeConfigServers({
    configFile: file,
    servers: [['/bot', 'orca']],
    stagedSuffix: '.staged',
    deadline: Infinity
  })
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'claude-config-drop-'))
  file = join(folder, '.claude.json')
  writeFileSync(file, config({ orca: {} }, 0))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

it('keeps a save another program makes between the read and the replace', () => {
  meanwhile = () => {
    meanwhile = () => {}
    writeFileSync(file, config({ orca: {} }, 'meanwhile'))
  }
  drop()
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(config({}, 'meanwhile')))
  expect(readdirSync(folder)).toEqual(['.claude.json'])
})

it('leaves the file to a program that never stops saving, and says so', () => {
  let saves = ''
  meanwhile = () => writeFileSync(file, config({ orca: {} }, (saves += 'x')))
  expect(drop).toThrow('kept changing')
  expect(readFileSync(file, 'utf8')).toBe(config({ orca: {} }, saves))
  expect(readdirSync(folder)).toEqual(['.claude.json'])
})
