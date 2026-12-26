import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withClaudeOwnFolderResume } from './claude-own-folder-resume'

// The real one starts the user's login shell.
vi.mock('../../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ CLAUDE_CONFIG_DIR: join(home, 'exported') })
}))

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca claude own folder-'))
  for (const folder of ['.claude', '.claude-work', 'exported']) {
    mkdirSync(join(home, folder))
  }
  vi.stubEnv('HOME', home)
  vi.stubEnv('SHELL', '/bin/zsh')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const resume = (
  folder: string,
  command = "claude '--resume' 's1'",
  args: { resumeOrigin?: 'saved'; connectionId?: string } = { resumeOrigin: 'saved' },
  paneEnv: NodeJS.ProcessEnv = {}
): Promise<string | undefined> =>
  withClaudeOwnFolderResume(
    {
      shellOverride: undefined,
      args: {
        ...args,
        resumeProviderSession: {
          key: 'session_id',
          id: 's1',
          transcriptPath: join(home, folder, 'projects', '-repo', 's1.jsonl')
        }
      }
    },
    command,
    'claude',
    'posix',
    paneEnv
  )

it.skipIf(process.platform === 'win32')(
  'names the folder a restored conversation lives in, on the claude command alone',
  async () => {
    const assignment = `CLAUDE_CONFIG_DIR='${home}/.claude-work'`

    expect(await resume('.claude-work')).toBe(`${assignment} claude '--resume' 's1'`)
    expect(await resume('.claude-work', "cd '/repo' && claude --resume s1")).toBe(
      `cd '/repo' && ${assignment} claude --resume s1`
    )
  }
)

it.skipIf(process.platform === 'win32')(
  'leaves every launch it cannot place in the user’s own folder as built',
  async () => {
    const plain = "claude '--resume' 's1'"

    expect(await resume('.claude')).toBe(plain)
    expect(await resume('exported')).toBe(plain)
    expect(await resume('deleted')).toBe(plain)
    mkdirSync(join(home, 'other', '.claude'), { recursive: true })
    expect(
      await resume(
        join('other', '.claude'),
        plain,
        { resumeOrigin: 'saved' },
        { HOME: join(home, 'other') }
      )
    ).toBe(plain)
    expect(await resume('.claude-work', plain, {})).toBe(plain)
    expect(
      await resume('.claude-work', plain, { resumeOrigin: 'saved', connectionId: 'ssh' })
    ).toBe(plain)
    for (const command of [
      'caffeinate claude --resume s1',
      'CLAUDE_CONFIG_DIR=~/.other claude --resume s1'
    ]) {
      expect(await resume('.claude-work', command)).toBe(command)
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the spelling of a folder the pane already names, which the macOS login is stored under',
  async () => {
    const plain = "claude '--resume' 's1'"
    const inPane = (configDir: string) =>
      resume('.claude-work', plain, { resumeOrigin: 'saved' }, { CLAUDE_CONFIG_DIR: configDir })

    expect(await inPane(`${home}/.claude-work/`)).toBe(plain)
    expect(await inPane(`${home}//.claude/../.claude-work`)).toBe(plain)
    expect(await inPane(`${home}/.claude`)).toBe(
      `CLAUDE_CONFIG_DIR='${home}/.claude-work' ${plain}`
    )
  }
)
