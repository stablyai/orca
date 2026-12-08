import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { browseServerDirectory } from './runtime-server-environment-commands'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'browse-whitespace-')))
  mkdirSync(join(root, 'foo'))
  writeFileSync(join(root, 'foo', 'plain.txt'), '')
  mkdirSync(join(root, 'foo '))
  writeFileSync(join(root, 'foo ', 'trailing.txt'), '')
  mkdirSync(join(root, '   '))
  writeFileSync(join(root, '   ', 'spaces.txt'), '')
  mkdirSync(join(root, 'typed'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const names = async (path: string) =>
  (await browseServerDirectory(path)).entries.map((entry) => entry.name)

it('lists a clicked folder whose name ends in whitespace, not its trimmed sibling', async () => {
  expect(await names(join(root, 'foo '))).toEqual(['trailing.txt'])
  expect(await names(join(root, '   '))).toEqual(['spaces.txt'])
  expect(await names(join(root, 'foo'))).toEqual(['plain.txt'])
})

it('still trims a typed path that only exists without its surrounding whitespace', async () => {
  const listing = await browseServerDirectory(`  ${join(root, 'typed')}  `)
  expect(listing.resolvedPath).toBe(join(root, 'typed'))
})
