import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as agySelection from '../../../antigravity/accounts/agy-account-selection'
import { rememberManagedAgentRelease } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { captureLoginShellEnvironment } from '../../../shell-environment/login-shell-environment'
import {
  prepareHostAntigravityRunner,
  resolveAntigravityHostProgram
} from './antigravity-usage-host-program'

const homes: string[] = []

afterEach(() => {
  rememberManagedAgentRelease('antigravity', null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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

it.skipIf(process.platform === 'win32')(
  'does not mark private logins ready when the login shell recovers while agy --version is running',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-agy-mark-race-'))
    homes.push(root)
    const copy = join(root, 'agent-runtimes', 'antigravity-cli', '1.6.7')
    const own = join(root, 'shell-only-bin')
    mkdirSync(copy, { recursive: true })
    mkdirSync(own, { recursive: true })
    const copyBin = join(copy, 'agy')
    const ownBin = join(own, 'agy')
    writeFileSync(copyBin, '#!/bin/sh\nsleep 0.6\necho 1.6.7\n')
    chmodSync(copyBin, 0o755)
    writeFileSync(ownBin, '#!/bin/sh\necho 1.5.10\n')
    chmodSync(ownBin, 0o755)
    // First read fails (fallback); background refresh recovers after 0.25s with own 1.5.10 on PATH.
    const shell = join(root, 'sh')
    writeFileSync(
      shell,
      `#!/bin/bash\n[ -e "${root}/second" ] || { touch "${root}/second"; exit 1; }\nsleep 0.25\nexport PATH="${own}:$PATH"\nexec /bin/bash -c "$2"\n`
    )
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    vi.stubEnv('HOME', root)
    vi.stubEnv('PATH', '/usr/bin:/bin')
    rememberManagedAgentRelease('antigravity', copy)

    const note = vi.spyOn(agySelection, 'noteStockAgyVersion').mockImplementation(() => {})
    const realNow = Date.now
    let offsetMs = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs)

    await hostShellEnvironment()
    expect((await captureLoginShellEnvironment({ cachedOnly: true })).status).toBe('fallback')

    // Past the 10s shell TTL: returns the cached fallback while starting a background refresh.
    offsetMs = 11_000
    const runner = await prepareHostAntigravityRunner('agy', {})
    expect(runner?.program).toBe(copyBin)
    const check = await runner?.verifyVersion()
    expect(check).toEqual({ supported: true, version: '1.6.7' })
    expect((await captureLoginShellEnvironment({ cachedOnly: true })).status).toBe('captured')
    expect(note).not.toHaveBeenCalled()

    // The very next check uses the recovered shell and picks the user's own 1.5.10.
    const nextRunner = await prepareHostAntigravityRunner('agy', {})
    expect(nextRunner?.program).toBe(ownBin)
  },
  15_000
)
