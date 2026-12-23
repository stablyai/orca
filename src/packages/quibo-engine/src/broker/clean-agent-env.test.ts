import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isCredentialName } from './credential-names'

const HOOKS = join(__dirname, '../../hooks')
const SCRIPT = join(HOOKS, 'clean-agent-env.sh')
/** Names only, as the program that a shell starts really gets them. */
const NAMES = `/usr/bin/awk 'BEGIN { for (name in ENVIRON) print name }'`
const PROFILE = [
  'export PROFILE_TOKEN=invented-1 GITHUB_PERSONAL_ACCESS_TOKEN=invented-2 plain_api_key=invented-3',
  'export DB_PASSWORD_OLD=invented-4 STRIPE_SECRET=invented-5 PLAIN_SETTING=kept'
].join('\n')
const KEPT = [
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_PANE_KEY',
  'QUIBO_SESSION_TOKEN'
]

let home: string

const shells = (
  [
    ['/bin/zsh', '.zshrc'],
    ['/bin/bash', '.bash_profile']
  ] as const
).filter(([path]) => existsSync(path))

/** A login shell with an empty home of its own, as a terminal starts one. */
const start = (shell: string, line: string) =>
  spawnSync(shell, ['-l', '-i', '-c', line], {
    encoding: 'utf8',
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      TERM: 'dumb',
      TERMINAL_TOKEN: 'invented-6',
      QUIBO_CLEAN_HOOKS: HOOKS,
      SSH_AUTH_SOCK: '/invented/socket',
      ...Object.fromEntries(KEPT.map((name) => [name, 'kept']))
    }
  })

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'quibo-clean-'))
})
afterEach(() => rm(home, { recursive: true, force: true }))

describe.skipIf(process.platform === 'win32').each(shells)('the cleaned %s', (shell, profile) => {
  beforeEach(() => writeFile(join(home, profile), PROFILE))

  it('leaves the agent only the exact keep-list, also of what the profile sets again', () => {
    const { stdout } = start(shell, `. '${SCRIPT}' && ${NAMES}`)
    const names = stdout.trim().split('\n')
    expect(names.filter(isCredentialName).sort()).toEqual([
      'CLAUDE_CODE_MESSAGING_TOKEN',
      // Not a value: it stops gh from looking in the keychain.
      'GH_TOKEN',
      'ORCA_AGENT_HOOK_TOKEN',
      'ORCA_PANE_KEY',
      'QUIBO_SESSION_TOKEN'
    ])
    expect(names).toContain('PLAIN_SETTING')
    expect(names).not.toContain('SSH_AUTH_SOCK')
    expect(stdout).not.toContain('invented')
  })

  it('does not start the agent when a credential cannot be removed', async () => {
    await writeFile(join(home, profile), `${PROFILE}\nreadonly PROFILE_TOKEN`)
    const { stdout, stderr } = start(shell, `. '${SCRIPT}' && echo started`)
    expect(stdout).not.toContain('started')
    expect(stderr).toContain('PROFILE_TOKEN')
    expect(stderr).not.toContain('invented')
  })

  it.each(['command', 'awk', '['])('is not fooled by a profile that replaces %s', async (name) => {
    await writeFile(join(home, profile), `${PROFILE}\n${name}() { echo .; }`)
    const { stdout } = start(shell, `. '${SCRIPT}' && ${NAMES}`)
    expect(stdout).toContain('QUIBO_SESSION_TOKEN')
    expect(stdout).not.toMatch(/PROFILE_TOKEN|GITHUB_PERSONAL|plain_api_key|DB_PASSWORD|STRIPE/)
  })

  it('gives git no saved sign-in, and the agent only the gh of Quibo', async () => {
    await writeFile(join(home, '.gitconfig'), '[credential]\n\thelper = store\n')
    await writeFile(join(home, '.git-credentials'), 'https://t:invented-7@github.com\n')
    const fill = `printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill`
    const { stdout } = start(shell, `. '${SCRIPT}' && { command -v gh; ${fill}; }`)
    expect(stdout.split('\n')[0]).toBe(join(HOOKS, 'agent-bin/gh'))
    expect(stdout).not.toContain('invented-7')
    // The same question with nothing cleaned does get it.
    expect(start(shell, fill).stdout).toContain('invented-7')
  })
})

describe('gh through Quibo', () => {
  it.each([
    ['pr', 'merge'],
    ['api', 'user'],
    ['auth', 'token'],
    ['pr', 'view', '7'],
    ['push', '-f']
  ])('refuses gh %s %s', (...args) => {
    const shim = join(HOOKS, 'gh-through-quibo.mjs')
    expect(() =>
      execFileSync(process.execPath, [shim, ...args], { env: {}, stdio: 'pipe' })
    ).toThrow(/Quibo does not/)
  })
})
