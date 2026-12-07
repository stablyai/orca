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
    ['src/utilsFoo.ts', 'src/utilsFoo.ts'],
    ['src/main/tab-utilsCore.ts', 'src/main/tab-utilsCore.ts'],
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

  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root }
    )

  it('drops a committed file renamed in the working tree before staging', () => {
    root = mkdtempSync(path.join(tmpdir(), 'vague-module-name-'))
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src/schema-helpers.ts'), '')
    git('init', '-q')
    git('add', 'src/schema-helpers.ts')
    git('commit', '-qm', 'init')
    rmSync(path.join(root, 'src/schema-helpers.ts'))
    writeFileSync(path.join(root, 'src/schema-fields.ts'), '')
    writeFileSync(path.join(root, 'src/newUtils.ts'), '')

    expect(collectVagueModuleEntries(root)).toEqual(['src/newUtils.ts'])
  })

  it('keeps a staged addition removed from the working tree, since the commit still has it', () => {
    root = mkdtempSync(path.join(tmpdir(), 'vague-module-name-'))
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src/stagedUtils.ts'), '')
    git('init', '-q')
    git('add', 'src/stagedUtils.ts')
    rmSync(path.join(root, 'src/stagedUtils.ts'))

    expect(collectVagueModuleEntries(root)).toEqual(['src/stagedUtils.ts'])
  })
})
