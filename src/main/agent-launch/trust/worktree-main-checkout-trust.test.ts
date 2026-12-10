import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { inheritMainCheckoutTrustForCreatedWorktree } from './worktree-main-checkout-trust'

/** Each points an agent's trust store away from the home this test builds. */
const ISOLATED_ENV = [
  'HOME',
  'USERPROFILE',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'QWEN_CONFIG_DIR',
  'QWEN_CLI_HOME',
  'QWEN_HOME'
]

const savedEnv = new Map<string, string | undefined>()
let silencedConsole: MockInstance[] = []

let root: string
let home: string
let mainCheckout: string
let worktree: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worktree-trust-')))
  home = join(root, 'home')
  mainCheckout = join(root, 'repo')
  worktree = join(root, 'worktrees', 'feature')
  for (const dir of [join(home, '.qoder'), join(home, '.qwen'), mainCheckout, worktree]) {
    mkdirSync(dir, { recursive: true })
  }
  for (const name of ISOLATED_ENV) {
    savedEnv.set(name, process.env[name])
    delete process.env[name]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  silencedConsole = (['info', 'warn'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {})
  )
})

afterEach(() => {
  for (const silenced of silencedConsole) {
    silenced.mockRestore()
  }
  for (const [name, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  savedEnv.clear()
  rmSync(root, { recursive: true, force: true })
})

function claudeConfig(): string {
  return join(home, '.claude.json')
}
function qoderConfig(): string {
  return join(home, '.qoder', 'settings.json')
}
function qwenConfig(): string {
  return join(home, '.qwen', 'settings.json')
}
function everyConfig(): string[] {
  return [claudeConfig(), qoderConfig(), qwenConfig()]
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function readJson(file: string): Record<string, unknown> {
  return parseJsonc(readFileSync(file, 'utf8'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readTrustDirectories(file: string): string[] {
  const permissions = readJson(file).permissions
  if (!isRecord(permissions) || !Array.isArray(permissions.trustDirectories)) {
    return []
  }
  return permissions.trustDirectories.filter((entry): entry is string => typeof entry === 'string')
}

/** Content and mtime together, so an identical rewrite still reads as a change. */
function snapshot(file: string): { content: string; mtimeMs: number } | null {
  try {
    return { content: readFileSync(file, 'utf8'), mtimeMs: statSync(file).mtimeMs }
  } catch {
    return null
  }
}

function trustMainCheckoutForClaude(): void {
  writeJson(claudeConfig(), {
    oauthAccount: { emailAddress: 'dev@example.com' },
    projects: { [mainCheckout]: { hasTrustDialogAccepted: true, allowedTools: ['Bash'] } }
  })
}

function trustMainCheckoutFor(agent: 'qoder' | 'qwen'): void {
  const trusted = { trustDirectories: [realpathSync.native(mainCheckout)] }
  if (agent === 'qoder') {
    // Qoder's settings.json is plain JSON.
    writeJson(qoderConfig(), { theme: 'dark', permissions: trusted })
    return
  }
  // Qwen keeps comments: the edit must preserve them.
  writeFileSync(
    qwenConfig(),
    `{\n  // theme\n  "theme": "dark",\n  "permissions": ${JSON.stringify(trusted)}\n}\n`
  )
}

async function inherit(
  overrides: Partial<Parameters<typeof inheritMainCheckoutTrustForCreatedWorktree>[0]> = {}
) {
  return inheritMainCheckoutTrustForCreatedWorktree({
    enabled: true,
    worktreePath: worktree,
    mainCheckoutPath: mainCheckout,
    ...overrides
  })
}

describe('inheritMainCheckoutTrustForCreatedWorktree', () => {
  it('writes no trust when the setting is off, though the main checkout is trusted', async () => {
    trustMainCheckoutForClaude()
    trustMainCheckoutFor('qoder')
    trustMainCheckoutFor('qwen')
    const before = everyConfig().map(snapshot)

    await inherit({ enabled: false })

    expect(everyConfig().map(snapshot)).toEqual(before)
  })

  it('trusts the new worktree for Claude and leaves the main checkout entry as it was', async () => {
    trustMainCheckoutForClaude()
    writeJson(qoderConfig(), { permissions: { trustDirectories: ['/unrelated/project'] } })
    const qoderBefore = snapshot(qoderConfig())

    await inherit()

    const config = readJson(claudeConfig())
    expect(config.oauthAccount).toEqual({ emailAddress: 'dev@example.com' })
    expect(config.projects).toEqual({
      [mainCheckout]: { hasTrustDialogAccepted: true, allowedTools: ['Bash'] },
      [realpathSync.native(worktree)]: { hasTrustDialogAccepted: true }
    })
    // Qoder does not trust the main checkout and Qwen has no config: neither file changes.
    expect(snapshot(qoderConfig())).toEqual(qoderBefore)
    expect(existsSync(qwenConfig())).toBe(false)
  })

  it('leaves the trust file untouched when the agent does not trust the main checkout', async () => {
    // Another folder is trusted, and the main checkout only recorded a declined dialog.
    writeJson(claudeConfig(), {
      projects: {
        '/unrelated/project': { hasTrustDialogAccepted: true },
        [mainCheckout]: { hasTrustDialogAccepted: false }
      }
    })
    const before = snapshot(claudeConfig())

    await inherit()

    expect(snapshot(claudeConfig())).toEqual(before)
  })

  it('adds the new worktree for Qoder and Qwen Code when both trust the main checkout', async () => {
    trustMainCheckoutFor('qoder')
    trustMainCheckoutFor('qwen')

    await inherit()

    for (const file of [qoderConfig(), qwenConfig()]) {
      expect(readTrustDirectories(file)).toEqual([
        realpathSync.native(mainCheckout),
        realpathSync.native(worktree)
      ])
      expect(readJson(file).theme).toBe('dark')
    }
    expect(readFileSync(qwenConfig(), 'utf8')).toContain('// theme')
    // No Claude config exists, so nothing is created for it.
    expect(existsSync(claudeConfig())).toBe(false)
  })

  it('recognizes a main checkout the agent stored by its realpath when the repo is a symlink', async () => {
    const linkedCheckout = join(root, 'repo-link')
    symlinkSync(mainCheckout, linkedCheckout, 'junction')
    trustMainCheckoutFor('qwen')

    await inherit({ mainCheckoutPath: linkedCheckout })

    expect(readTrustDirectories(qwenConfig())).toEqual([
      realpathSync.native(mainCheckout),
      realpathSync.native(worktree)
    ])
  })

  it('writes nothing for a worktree whose agents run inside a WSL distro', async () => {
    trustMainCheckoutForClaude()
    trustMainCheckoutFor('qoder')
    trustMainCheckoutFor('qwen')
    const before = everyConfig().map(snapshot)

    await inherit({
      worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\worktrees\\feature'
    })
    await inherit({ wslDistro: 'Ubuntu' })

    expect(everyConfig().map(snapshot)).toEqual(before)
  })
})
