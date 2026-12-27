import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { refuseExistingClaudeBoundPointer, updateClaudeBoundPointer } from './claude-bound-pointer'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('a refusal asked for after an account folder always wins, and never creates a pointer', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-bound-pointer-'))
  const pointer = join(root, 'bound', 'a1')
  expect(await refuseExistingClaudeBoundPointer(pointer)).toBe(false)
  expect(readdirSync(root)).toEqual([])

  const home = updateClaudeBoundPointer(pointer, () => '/accounts/a1/home')
  const refused = refuseExistingClaudeBoundPointer(pointer)
  await home
  expect(await refused).toBe(true)
  expect(readFileSync(pointer, 'utf8')).toBe('unavailable')
  expect(readdirSync(join(root, 'bound'))).toEqual(['a1'])
})
