import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveAntigravityHostProgram } from './antigravity-usage-host-program'

const homes: string[] = []

afterEach(() => {
  for (const home of homes) {
    rmSync(home, { recursive: true, force: true })
  }
  homes.length = 0
})

it('finds a host agy in ~/.gemini/bin when that directory is absent from PATH', async () => {
  const platform = process.platform
  const home = mkdtempSync(join(tmpdir(), 'orca-agy-gemini-bin-'))
  homes.push(home)
  const bin = join(home, '.gemini', 'bin')
  mkdirSync(bin, { recursive: true })
  const stub = join(bin, platform === 'win32' ? 'agy.EXE' : 'agy')
  writeFileSync(stub, '#!/bin/sh\n')
  chmodSync(stub, 0o755)

  const env =
    platform === 'win32'
      ? { USERPROFILE: home, PATH: 'C:\\Windows\\System32', PATHEXT: '.EXE;.CMD;.BAT;.COM' }
      : { HOME: home, PATH: '/usr/bin:/bin' }

  await expect(resolveAntigravityHostProgram('agy', { platform, env })).resolves.toBe(stub)
})
