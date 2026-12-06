import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectVagueModuleEntries, vagueModuleEntry } from './check-vague-module-name-ratchet.mjs'

describe('vague module names', () => {
  it.each([
    ['src/main/helpers/tab-state.ts', 'src/main/helpers'],
    ['src/main/terminal-utils.ts', 'src/main/terminal-utils.ts'],
    ['src/tabHelpers.ts', 'src/tabHelpers.ts'],
    ['src/parseHtmlUtils.ts', 'src/parseHtmlUtils.ts'],
    ['src/parseHTMLUtils.ts', 'src/parseHTMLUtils.ts'],
    ['mobile/src/StringUtils.swift', 'mobile/src/StringUtils.swift']
  ])('flags %s', (file, entry) => {
    expect(vagueModuleEntry(file)).toBe(entry)
  })

  it.each([
    'src/main/tab-group-state.ts',
    'src/HTMLParser.ts',
    'src/ProcessUtilization.ts',
    'src/Miscellaneous.ts',
    'src/main/helpers.md'
  ])('accepts %s', (file) => {
    expect(vagueModuleEntry(file)).toBeNull()
  })
})

describe('collectVagueModuleEntries', () => {
  let root

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('drops a staged file renamed in the working tree before staging', () => {
    root = mkdtempSync(path.join(tmpdir(), 'vague-module-name-'))
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src/schema-helpers.ts'), '')
    writeFileSync(path.join(root, 'src/newUtils.ts'), '')
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', 'src/schema-helpers.ts'], { cwd: root })
    rmSync(path.join(root, 'src/schema-helpers.ts'))
    writeFileSync(path.join(root, 'src/schema-fields.ts'), '')

    expect(collectVagueModuleEntries(root)).toEqual(['src/newUtils.ts'])
  })
})
