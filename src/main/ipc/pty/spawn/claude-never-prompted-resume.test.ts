import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClaudeObservedConfigDirs } from '../../../claude-accounts/profiles/routing/claude-observed-config-dirs'
import { installClaudeObservedConfigDirs } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { withClaudeNeverPromptedFreshStart } from './claude-never-prompted-resume'

// The real one starts the user's login shell.
vi.mock('../../../shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ CLAUDE_CONFIG_DIR: exported })
}))

const ID = '0b8a6f1e-3c2d-4e5f-9a7b-1c2d3e4f5a6b'
const COMMAND = `claude '--effort' 'high' '--resume' '${ID}'`

let home: string
let exported: string | undefined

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
  installClaudeObservedConfigDirs(undefined)
  exported = undefined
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

it.skipIf(process.platform === 'win32')(
  'restores a first Claude pane before projects holds anything without discarding a moved session',
  async () => {
    const config = join(home, '.claude')
    const projects = join(config, 'projects')
    const transcriptPath = join(projects, '-repo', `${ID}.jsonl`)
    const reopen = () =>
      restore({ resumeProviderSession: { key: 'session_id', id: ID, transcriptPath } })
    const kept = { command: COMMAND, resumeArgvDropped: false }
    rmSync(projects, { recursive: true })
    expect(await reopen()).toEqual(kept)

    const observed = join(home, 'observed.json')
    const registry = () => new ClaudeObservedConfigDirs(observed, () => ({}))
    installClaudeObservedConfigDirs(registry())
    mkdirSync(join(config, 'session-env', ID), { recursive: true })
    expect(await reopen()).toEqual({ command: "claude '--effort' 'high'", resumeArgvDropped: true })

    exported = join(home, '.claude-work')
    writeFileSync(recorded(), '')
    expect(await reopen()).toEqual(kept)
    exported = undefined

    // A wrapper can report its home before Claude creates projects. No second hook follows a move.
    rmSync(join(home, '.claude-work', 'projects'), { recursive: true })
    registry().observeTranscriptPath(recorded())
    mkdirSync(join(home, '.claude-work', 'projects', '-repo'), { recursive: true })
    writeFileSync(recorded(), '')
    const restarted = registry()
    installClaudeObservedConfigDirs(restarted)
    expect(await reopen()).toEqual(kept)
    expect(restarted.list()).toEqual([])
    restarted.observeTranscriptPath(recorded())
    expect(restarted.list()).toEqual([join(home, '.claude-work')])

    writeFileSync(observed, '{')
    const unreadable = registry()
    expect(unreadable.list()).toEqual([])
    installClaudeObservedConfigDirs(unreadable)
    expect(await reopen()).toEqual(kept)
    // An ordinary hook must not turn a damaged registry into proof that only the default home exists.
    mkdirSync(projects)
    unreadable.observeTranscriptPath(transcriptPath)
    installClaudeObservedConfigDirs(registry())
    expect(await reopen()).toEqual(kept)
    rmSync(projects, { recursive: true })
    writeFileSync(observed, JSON.stringify([join(home, '.claude-work')]))
    installClaudeObservedConfigDirs(registry())
    expect(await reopen()).toEqual(kept)
    rmSync(observed)
    expect(await reopen()).toEqual(kept)
    installClaudeObservedConfigDirs(undefined)
    writeFileSync(join(config, 'history.jsonl'), '{}')
    expect(await reopen()).toEqual(kept)
    rmSync(join(config, 'history.jsonl'))

    // Newer Claude versions create an empty projects before the hook, so its home is observed.
    writeFileSync(observed, JSON.stringify([config]))
    installClaudeObservedConfigDirs(registry())
    expect(await reopen()).toEqual(kept)
    mkdirSync(projects)
    expect(await reopen()).toEqual({ command: "claude '--effort' 'high'", resumeArgvDropped: true })
    writeFileSync(join(config, 'history.jsonl'), '{}')
    expect(await reopen()).toEqual(kept)
    rmSync(join(config, 'history.jsonl'))
    rmSync(join(config, 'session-env', ID), { recursive: true })
    expect(await reopen()).toEqual(kept)
    mkdirSync(join(config, 'session-env', ID))
    writeFileSync(observed, JSON.stringify([config, join(home, '.claude-other')]))
    installClaudeObservedConfigDirs(registry())
    expect(await reopen()).toEqual(kept)
    writeFileSync(observed, JSON.stringify([config]))
    installClaudeObservedConfigDirs(registry())
    rmSync(projects, { recursive: true })
    mkdirSync(join(home, 'empty'))
    symlinkSync(join(home, 'empty'), projects)
    expect(await reopen()).toEqual(kept)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps a moved conversation when an early wrapper hook reaches a full registry',
  async () => {
    const observed = join(home, 'observed.json')
    const registry = () => new ClaudeObservedConfigDirs(observed, () => ({}))
    const homes = Array.from({ length: 32 }, (_, index) => join(home, `profile-${index}`))
    for (const dir of homes) {
      mkdirSync(join(dir, 'projects', '-repo'), { recursive: true })
    }
    writeFileSync(observed, JSON.stringify(homes))
    const moved = join(home, 'profile-31', 'projects', '-repo', `${ID}.jsonl`)
    writeFileSync(moved, '')
    mkdirSync(join(home, 'wrapper'))
    registry().observeTranscriptPath(join(home, 'wrapper', 'projects', '-repo', `${ID}.jsonl`))

    const restarted = registry()
    installClaudeObservedConfigDirs(restarted)
    expect(await restore()).toEqual({ command: COMMAND, resumeArgvDropped: false })
    expect(restarted.list()).toEqual(homes)

    rmSync(moved)
    expect((await restore()).resumeArgvDropped).toBe(true)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps a moved transcript through registry loss and resumes fresh starts after wrapper cleanup',
  async () => {
    const observed = join(home, 'observed.json')
    const registry = () => new ClaudeObservedConfigDirs(observed, () => ({}))
    const writer = registry()
    for (let index = 0; index < 66; index++) {
      const dir = join(home, `wrapper-${index}`)
      mkdirSync(dir)
      writer.observeTranscriptPath(join(dir, 'projects', '-repo', `${ID}.jsonl`))
    }
    const bucket = join(home, 'wrapper-0', 'projects', '-repo')
    mkdirSync(bucket, { recursive: true })
    const moved = join(bucket, `${ID}.jsonl`)
    writeFileSync(moved, '')
    installClaudeObservedConfigDirs(registry())
    expect((await restore()).resumeArgvDropped).toBe(false)
    const saved = readFileSync(observed)
    rmSync(observed)
    expect((await restore()).resumeArgvDropped).toBe(false)

    writeFileSync(observed, saved)
    rmSync(join(home, 'wrapper-1'), { recursive: true })
    rmSync(join(home, 'wrapper-2'), { recursive: true })
    installClaudeObservedConfigDirs(registry())
    expect((await restore()).resumeArgvDropped).toBe(false)
    rmSync(moved)
    expect((await restore()).resumeArgvDropped).toBe(true)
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

    const job = join(home, '.claude-work', 'jobs', '0b8a6f1e')
    mkdirSync(job, { recursive: true })
    writeFileSync(join(job, 'state.json'), JSON.stringify({ sessionId: ID }))
    expect(await restore()).toEqual(kept)
    rmSync(job, { recursive: true })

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

it.skipIf(process.platform === 'win32')(
  'keeps the resume while any other known Claude home is linked to the transcript or offline',
  async () => {
    const kept = { command: COMMAND, resumeArgvDropped: false }
    const other = join(home, 'disk', 'claude')
    const target = join(home, 'target')
    const observed = join(home, 'observed.json')
    writeFileSync(observed, JSON.stringify([other]))
    const observe = () =>
      installClaudeObservedConfigDirs(new ClaudeObservedConfigDirs(observed, () => ({})))
    const exportIt = () => {
      installClaudeObservedConfigDirs(undefined)
      exported = other
    }

    for (const know of [observe, exportIt]) {
      know()
      expect(await restore()).toEqual(kept)

      mkdirSync(join(home, 'disk'))
      expect((await restore()).resumeArgvDropped).toBe(true)

      mkdirSync(other)
      symlinkSync(target, join(other, 'projects'))
      expect(await restore()).toEqual(kept)

      mkdirSync(join(target, '-repo'), { recursive: true })
      expect((await restore()).resumeArgvDropped).toBe(true)
      writeFileSync(join(target, '-repo', `${ID}.jsonl`), '')
      expect(await restore()).toEqual(kept)

      rmSync(join(home, 'disk'), { recursive: true })
      rmSync(target, { recursive: true })
    }
  }
)
