import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withClaudeNeverPromptedFreshStart } from './claude-never-prompted-resume'

const ID = '0b8a6f1e-3c2d-4e5f-9a7b-1c2d3e4f5a6b'
const COMMAND = `claude '--effort' 'high' '--resume' '${ID}'`

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca never prompted-'))
  for (const folder of ['.claude', '.claude-work']) {
    mkdirSync(join(home, folder, 'projects', '-repo'), { recursive: true })
  }
  vi.stubEnv('HOME', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const recorded = () => join(home, '.claude-work', 'projects', '-repo', `${ID}.jsonl`)

type Args = Parameters<typeof withClaudeNeverPromptedFreshStart>[0]['args']

const restore = (args: Partial<Args> = {}, wslDistro: string | null = null) =>
  withClaudeNeverPromptedFreshStart(
    {
      codexRuntime: 'host',
      expectedWslDistro: wslDistro,
      args: {
        resumeOrigin: 'saved',
        resumeProviderSession: { key: 'session_id', id: ID, transcriptPath: recorded() },
        ...args
      }
    },
    COMMAND,
    'claude',
    'posix'
  )

it.skipIf(process.platform === 'win32')(
  'starts a restored pane nothing was sent in fresh, with the flags it launched with',
  async () => {
    expect(await restore()).toEqual({
      command: "claude '--effort' 'high'",
      resumeArgvDropped: true
    })
  }
)

// Each row is a conversation that may exist, or a launch whose transcript this host cannot see.
it.skipIf(process.platform === 'win32')(
  'keeps the resume unless the conversation is proven absent',
  async () => {
    const kept = { command: COMMAND, resumeArgvDropped: false }
    const at = (...segments: string[]) => {
      mkdirSync(join(home, ...segments.slice(0, -1)), { recursive: true })
      writeFileSync(join(home, ...segments), '')
    }

    expect(await restore({ resumeOrigin: undefined })).toEqual(kept)
    expect(await restore({ connectionId: 'ssh-1' })).toEqual(kept)
    expect(await restore({}, 'Ubuntu')).toEqual(kept)
    expect(
      await restore({
        launchConfig: { agentArgs: '', agentEnv: {}, forkParentSessionId: 'parent' }
      })
    ).toEqual(kept)
    expect(await restore({ resumeProviderSession: { key: 'session_id', id: ID } })).toEqual(kept)

    at('.claude', 'projects', '-elsewhere', `${ID}.jsonl`)
    expect(await restore()).toEqual(kept)
    rmSync(join(home, '.claude', 'projects', '-elsewhere'), { recursive: true })

    // A launch-time CLAUDE_CONFIG_DIR that none of Orca's roots name.
    at('.claude-work', 'projects', '-moved', `${ID}.jsonl`)
    expect(await restore()).toEqual(kept)
    rmSync(join(home, '.claude-work', 'projects', '-moved'), { recursive: true })

    at('.claude-work', 'projects', '-repo', `${ID}.jsonl`)
    expect(await restore()).toEqual(kept)
  }
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps the resume when a project folder cannot be read',
  async () => {
    for (const bucket of ['-repo', '-other']) {
      const folder = join(home, '.claude-work', 'projects', bucket)
      mkdirSync(folder, { recursive: true })
      chmodSync(folder, 0o000)
      const result = await restore()
      chmodSync(folder, 0o755)
      expect(result).toEqual({ command: COMMAND, resumeArgvDropped: false })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the resume when a projects folder is missing, empty or behind a link',
  async () => {
    const kept = { command: COMMAND, resumeArgvDropped: false }
    const work = join(home, '.claude-work')
    const projects = join(work, 'projects')
    const bucket = join(projects, '-linked')
    const target = join(home, 'disk')

    symlinkSync(target, bucket)
    expect(await restore()).toEqual(kept)
    mkdirSync(target)
    writeFileSync(join(target, `${ID}.jsonl`), '')
    expect(await restore()).toEqual(kept)

    rmSync(projects, { recursive: true })
    expect(await restore()).toEqual(kept)
    mkdirSync(projects)
    expect(await restore()).toEqual(kept)

    rmSync(work, { recursive: true })
    symlinkSync(join(home, 'unmounted'), work)
    expect(await restore()).toEqual(kept)
  }
)
