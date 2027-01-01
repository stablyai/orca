import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

// Only what the script runs: /usr/bin itself may hold this computer's own grok.
function linkSystemTools(folder: string): void {
  mkdirSync(folder)
  for (const tool of ['cat', 'grep', 'timeout']) {
    const path = [`/usr/bin/${tool}`, `/bin/${tool}`].find((candidate) => existsSync(candidate))
    if (!path) {
      throw new Error(`This test needs ${tool}.`)
    }
    symlinkSync(path, join(folder, tool))
  }
}

const USAGE_OK = `echo '{"status":"ok","plan":"Free","period":null,"usedPercent":1.5,"resetsAt":null}'`

// The fake CLI records any call that is not --help or `usage --json`, as a prompt would be.
function readUsage(auth: string, commands: string, usageCommand = USAGE_OK, version = '2.0.31') {
  const home = mkdtempSync(join(tmpdir(), 'grok-wsl-'))
  homes.push(home)
  mkdirSync(join(home, '.grok', 'bin'), { recursive: true })
  writeFileSync(join(home, '.grok', 'auth.json'), auth)
  writeFileSync(
    join(home, '.grok', 'bin', 'grok'),
    `#!/bin/sh
case "$*" in
  --help) printf 'Usage: grok [PROMPT]\\n  usage of this tool\\n\\nCommands:\\n${commands}' ;;
  --version) echo 'grok ${version}' ;;
  'usage --json') : > "$HOME/usage-ran"
    ${usageCommand} ;;
esac
`,
    { mode: 0o755 }
  )
  const tools = join(home, 'tools')
  linkSystemTools(tools)
  writeFileSync(
    join(tools, 'date'),
    `#!/bin/sh
if [ "$1" = +%s ]; then echo ${Date.UTC(2030, 0, 1) / 1000}; else exec /bin/date "$@"; fi
`,
    { mode: 0o755 }
  )
  const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', GROK_WSL_USAGE_SCRIPT], {
    encoding: 'utf8',
    env: { HOME: home, PATH: tools }
  })
  return {
    reading: parseGrokWslUsage({
      code: status,
      stdout,
      stderr,
      timedOut: false,
      environmentResolved: true
    }),
    usageRan: existsSync(join(home, 'usage-ran'))
  }
}

// The script never runs the CLI without `timeout`, which older macOS and Windows lack.
describe.skipIf(!existsSync('/usr/bin/timeout'))('Grok usage in a WSL distro', () => {
  const cursorLogin = (expiresAt: string | null) =>
    JSON.stringify(
      {
        'https://auth.x.ai::id': { key: 'other', expires_at: '2099-01-01T00:00:00Z' },
        'cursor::session': { key: 'secret', expires_at: expiresAt, oidc_issuer: 'x' }
      },
      null,
      2
    )
  const SIGNED_IN = cursorLogin('2099-01-01T00:00:00Z')

  // Grok 2.0.31 renews and rewrites a Cursor login inside `usage --json` once 5 minutes or less are left.
  it.each([
    ['expired', '2001-01-01T00:00:00Z'],
    ['about to be renewed by Grok', '2030-01-01T00:09:00Z'],
    ['undated', null]
  ])('never runs usage on a Cursor login that is %s', (_case, expiresAt) => {
    const { reading, usageRan } = readUsage(cursorLogin(expiresAt), '  usage   Print usage\\n')
    expect(usageRan).toBe(false)
    expect(reading?.usageMetadata?.failureKind).toBe('delegated-refresh-required')
  })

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

  // A CLI can list `usage` and still refuse the account's plan; an error would show Grok and retry every few minutes.
  // Grok 1.x never renews a Cursor login, so running it would not clear an expired notice.
  it.each([
    ['a current login', SIGNED_IN, '2.0.31'],
    ['an expired Cursor login on Grok 1.x', cursorLogin('2001-01-01T00:00:00Z'), '1.0.122']
  ])('hides Grok when its CLI refuses usage for the plan of %s', (_case, auth, version) => {
    const { reading } = readUsage(
      auth,
      '  usage   Print usage\\n',
      `echo "Error: can't show your plan's usage here yet. Run /usage inside grok instead." >&2; exit 1`,
      version
    )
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
