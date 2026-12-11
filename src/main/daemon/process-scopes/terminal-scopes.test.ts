import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveTerminalScopes } from './terminal-scopes'

let shim: string | undefined

afterEach(() => {
  if (shim) {
    rmSync(shim, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('resolveTerminalScopes', () => {
  it('wraps terminals with the system env, not a shadowing env earlier on PATH', () => {
    shim = mkdtempSync(join(tmpdir(), 'orca-terminal-scopes-'))
    for (const name of ['env', 'systemd-run']) {
      writeFileSync(join(shim, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    }

    const resolved = resolveTerminalScopes({
      env: { PATH: `${shim}:/usr/bin:/bin` },
      platform: 'linux',
      daemonScope: 'orca-daemon-test.scope',
      unifiedCgroup: () => true,
      run: (program) => ({
        code: 0,
        timedOut: false,
        stdout: program === 'busctl' ? '' : '0::/user.slice/orca_ptys_x.slice/run-1.scope\n'
      })
    })

    expect(resolved.scopes).toMatchObject({ on: { envBinary: '/usr/bin/env' } })
  })
})
