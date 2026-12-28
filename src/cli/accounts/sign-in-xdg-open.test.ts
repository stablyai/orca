import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DATA_ACCOUNT_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import { ACCOUNT_HANDLERS } from './account'

const realPlatform = process.platform
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orca-xdg-open-user's "))
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function writeScript(name: string, body: string): void {
  writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}

it.skipIf(realPlatform === 'win32')(
  'opens the sign-in page with the user XDG directories while the login keeps the staged ones',
  async () => {
    const record = (file: string): string =>
      `printf '%s\\n' "\${XDG_CONFIG_HOME-unset}" "\${XDG_DATA_HOME-unset}" "$1" > "$TEST_ROOT/${file}"`
    writeScript('xdg-open', record('browser'))
    writeScript(
      'opencode2',
      `case "$*" in *--help*) echo --standalone; exit 0;; esac\n${record('login')}\nxdg-open 'https://example.test/?a=1&b=2'`
    )
    // A Node beside the CLI puts this directory, and its plain xdg-open, first on PATH.
    writeScript('node', 'exit 0')
    vi.stubEnv('TEST_ROOT', root)
    vi.stubEnv('PATH', `${root}:/usr/bin:/bin`)
    vi.stubEnv('XDG_CONFIG_HOME', join(root, 'config'))
    vi.stubEnv('XDG_DATA_HOME', undefined)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async (method: string) => ({
      result:
        method === 'status.get'
          ? { capabilities: [DATA_ACCOUNT_RUNTIME_CAPABILITY] }
          : { accounts: [], activeAccountId: null }
    }))

    await ACCOUNT_HANDLERS['account add']({
      flags: new Map([['agent', 'opencode']]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an OpenCode sign-in only calls client.call.
      client: { call } as unknown as RuntimeClient,
      cwd: root,
      json: true
    })

    expect(readFileSync(join(root, 'browser'), 'utf8').split('\n')).toEqual([
      join(root, 'config'),
      'unset',
      'https://example.test/?a=1&b=2',
      ''
    ])
    const [loginConfig, loginData] = readFileSync(join(root, 'login'), 'utf8').split('\n')
    expect(loginConfig).toContain('orca-account-add-opencode-')
    expect(loginData).toContain('orca-account-add-opencode-')
  }
)
