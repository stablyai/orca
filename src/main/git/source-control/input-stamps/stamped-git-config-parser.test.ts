import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parseStampedGitConfigList } from './stamped-git-config-parser'

const cwd = resolve('fixture')
const locations = { hostWorktreePath: cwd, gitDir: join(cwd, '.git') }

it('rejects malformed keys and shifted scope fields before returning any records', () => {
  const first = 'system\0file:.git/config\0core.untrackedcache\ntrue\0'
  for (const key of [
    '.',
    '.value',
    'core.',
    'bad section.value',
    'core.9value',
    'file:.git/config'
  ]) {
    const malformed = `${first}local\0file:.git/config\0${key}\0`
    expect(parseStampedGitConfigList(malformed, locations, true, cwd)).toBeNull()
  }
  for (const scope of ['file:shifted', 'with space', 'unknown\n', '']) {
    const shifted = `${first}${scope}\0file:.git/config\0core.untrackedcache\0`
    expect(parseStampedGitConfigList(shifted, locations, true, cwd)).toBeNull()
  }
})

it('accepts no records, Git subsection syntax and well-formed future scope labels', () => {
  const empty = parseStampedGitConfigList('', locations, true, cwd)
  expect(empty?.inputFiles).toEqual([])
  expect(empty?.values).toEqual(new Map())
  const file = join(cwd, 'config')
  const origin = `future-scope_2\0file:${file}\0`
  const records = [
    '.tool.flag\nyes',
    '..flag\nyes',
    'remote..url\nlocal',
    'remote.Dot. with spaces :é\u2028name.fetch\nlocal',
    'core.untrackedcache'
  ]
    .map((field) => `${origin}${field}\0`)
    .join('')
  const parsed = parseStampedGitConfigList(records, locations, true, cwd)
  expect(parsed?.values.get('core.untrackedcache')).toBe('true')
  expect(parsed?.inputFiles).toEqual([file])
  expect(parsed?.systemFiles).toEqual(new Map())
})
