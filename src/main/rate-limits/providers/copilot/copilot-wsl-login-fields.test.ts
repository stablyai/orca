import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COPILOT_LOGIN_FIELDS_FUNCTIONS, parseCopilotLoginFields } from './copilot-wsl-login-fields'

// Stock Fedora WSL ships no awk (#65477); the shell tokenizer must emit the very same lines.
const WITHOUT_AWK = 'awk() { return 127; };'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function filter(config: string, shadow: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'copilot-fields-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'config.json'), config)
  return execFileSync(
    'sh',
    [
      '-c',
      `${shadow} ${COPILOT_LOGIN_FIELDS_FUNCTIONS}\ncopilot_login_fields "$1"`,
      'sh',
      join(dir, 'config.json')
    ],
    { encoding: 'utf8' }
  )
}

describe.skipIf(process.platform === 'win32')('Copilot login fields filter', () => {
  it('emits the same login fields with or without awk, and nothing else', () => {
    const config = [
      '// { "lastLoggedInUser": { "login": "commented" } }',
      '{ /* { [ "login": "block',
      '   still in the block */ "secretValue": "do-not-read", "token": "gho_secret",',
      '  "trustedFolders": ["C:\\\\[folder", "quote\\"brace{bracket[", "tab\there"],',
      '  "loggedInUsers": [ { "login": "first", "host": "https://github.com" } ],',
      '  "lastLoggedInUser":\r',
      `  { "host": "https://ghe.example.com", "login": "wsl-dev", "pad": "${'p'.repeat(3000)}" } }`
    ].join('\n')
    const withAwk = filter(config, '')
    expect(filter(config, WITHOUT_AWK)).toBe(withAwk)
    expect(withAwk).not.toMatch(/do-not-read|secretValue|gho_secret|commented|block|pad/u)
    expect(
      parseCopilotLoginFields(withAwk.split('\n').map((line) => line.slice('field:'.length)))
    ).toEqual({
      login: 'wsl-dev',
      host: 'ghe.example.com'
    })
  })

  it('fails without awk on a line too long to tokenize in shell', () => {
    const config = `{ "lastLoggedInUser": { "login": "wsl-dev", "pad": "${'p'.repeat(5000)}" } }`
    expect(filter(config, '')).toContain('field:"login":"wsl-dev"')
    expect(() => filter(config, WITHOUT_AWK)).toThrow()
  })
})
