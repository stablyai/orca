import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GROK_WSL_USAGE_SCRIPT, parseGrokWslUsage } from './grok-wsl-usage'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

// The fake CLI records any call that is not --help or `usage --json`, as a prompt would be.
function readUsage(auth: string, commands: string) {
  const home = mkdtempSync(join(tmpdir(), 'grok-wsl-'))
  homes.push(home)
  mkdirSync(join(home, '.grok', 'bin'), { recursive: true })
  writeFileSync(join(home, '.grok', 'auth.json'), auth)
  writeFileSync(
    join(home, '.grok', 'bin', 'grok'),
    `#!/bin/sh
case "$*" in
  --help) printf 'Usage: grok [PROMPT]\\n  usage of this tool\\n\\nCommands:\\n${commands}' ;;
  'usage --json') touch "$HOME/usage-ran"
    echo '{"status":"ok","plan":"Free","period":null,"usedPercent":1.5,"resetsAt":null}' ;;
esac
`,
    { mode: 0o755 }
  )
  const stdout = execFileSync('/bin/sh', ['-c', GROK_WSL_USAGE_SCRIPT], {
    encoding: 'utf8',
    env: { HOME: home, PATH: '/usr/bin:/bin' }
  })
  return {
    reading: parseGrokWslUsage({
      code: 0,
      stdout,
      timedOut: false,
      environmentResolved: true
    }),
    usageRan: existsSync(join(home, 'usage-ran'))
  }
}

describe.skipIf(process.platform === 'win32')('Grok usage in a WSL distro', () => {
  const SIGNED_IN = '{"cursor::session":{"key":"secret"}}'

  it('reads usage from the distro CLI', () => {
    const { reading } = readUsage(SIGNED_IN, '  models  List\\n  usage   Print usage\\n')
    expect(reading).toMatchObject({ status: 'ok', planType: 'Free', weekly: { usedPercent: 1.5 } })
  })

  // An older CLI takes `usage` as a prompt, which would start a billed session on every poll.
  it('never runs usage on a CLI that does not list it', () => {
    const { reading, usageRan } = readUsage(SIGNED_IN, '  models  List\\n')
    expect(usageRan).toBe(false)
    expect(reading).toMatchObject({
      status: 'unavailable',
      usageMetadata: { unsupportedUsage: true }
    })
  })

  it('does not run the CLI after sign-out', () => {
    const { reading, usageRan } = readUsage('{}', '  usage   Print usage\\n')
    expect(usageRan).toBe(false)
    expect(reading?.usageMetadata?.failureKind).toBe('missing-credentials')
  })
})
