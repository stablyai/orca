import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { editClaudeConfigAsClaude } from './claude-config-command-edit'

let folder: string
let file: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'claude-config-edit-'))
  file = join(folder, '.claude.json')
  writeFileSync(file, '{"mine":1,"orca":1}')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

it('keeps a save another program makes between the read and the replace', async () => {
  let edits = 0
  await editClaudeConfigAsClaude(file, ({ orca: _orca, ...rest }) => {
    edits += 1
    if (edits === 2) {
      writeFileSync(file, '{"mine":1,"orca":1,"saved":"meanwhile"}')
    }
    return rest
  })
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mine: 1, saved: 'meanwhile' })
  expect(readdirSync(folder)).toEqual(['.claude.json'])
})

it('leaves the file to a program that never stops saving, and says so', async () => {
  let saves = 0
  const edit = editClaudeConfigAsClaude(file, (config) => {
    saves += 1
    writeFileSync(file, JSON.stringify({ orca: 1, saves: 'x'.repeat(saves) }))
    return { ...config, orca: undefined }
  })
  await expect(edit).rejects.toThrow('kept changing')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ orca: 1, saves: 'x'.repeat(saves) })
  expect(readdirSync(folder)).toEqual(['.claude.json'])
})
