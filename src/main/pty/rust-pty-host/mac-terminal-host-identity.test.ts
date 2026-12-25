import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  macTerminalHostIdentityArgs,
  macTerminalHostOwnIdentityEnabled,
  saveMacTerminalHostIdentityChoice
} from './mac-terminal-host-identity'

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-host-identity-'))
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})

it('changes who macOS asks about terminals only after a saved, readable opt-in', async () => {
  expect(macTerminalHostOwnIdentityEnabled(undefined)).toBe(false)
  expect(macTerminalHostOwnIdentityEnabled({})).toBe(false)
  expect(await macTerminalHostIdentityArgs(dir)).toEqual([])

  await saveMacTerminalHostIdentityChoice(dir, true)
  expect(await macTerminalHostIdentityArgs(dir)).toEqual(['--own-terminal-identity'])
  await saveMacTerminalHostIdentityChoice(dir, false)
  expect(await macTerminalHostIdentityArgs(dir)).toEqual([])

  const file = join(dir, 'mac-terminal-host-own-identity')
  await writeFile(file, 'o')
  expect(await macTerminalHostIdentityArgs(dir)).toEqual([])
  await rm(file)
  await mkdir(file)
  expect(await macTerminalHostIdentityArgs(dir)).toEqual([])
})
