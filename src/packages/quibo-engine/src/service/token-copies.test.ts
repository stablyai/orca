import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { refreshTokenCopies } from './token-copies'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-token-copies-'))
const at = (name: string) => path.join(home, name)
const read = (name: string) => fs.readFileSync(at(name), 'utf8').trim()

afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

it('replaces only copies of the previous token, and keeps them owner-only', () => {
  fs.writeFileSync(at('.quibo-engine-token'), 'other-engine\n', { mode: 0o600 })
  fs.writeFileSync(at('.quibo-engine-personal-token'), 'old\n', { mode: 0o644 })
  fs.writeFileSync(at('notes-token'), 'old\n')
  fs.mkdirSync(at('.quibo-engine-folder-token'))

  refreshTokenCopies('old', 'new', home)

  expect(read('.quibo-engine-personal-token')).toBe('new')
  expect(read('.quibo-engine-token')).toBe('other-engine')
  expect(read('notes-token')).toBe('old')
  if (process.platform !== 'win32') {
    expect(fs.statSync(at('.quibo-engine-personal-token')).mode & 0o777).toBe(0o600)
  }

  refreshTokenCopies(undefined, 'newer', home)
  expect(read('.quibo-engine-personal-token')).toBe('new')
})
