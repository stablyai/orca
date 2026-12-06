import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as atomicFilePublication from '../../filesystem/atomic-file-publication'
import { markMistralVibeWorkspaceTrusted } from './agent-trust-presets'
import {
  applyWorkspaceTrustOnThisHost,
  type WorkspaceTrustHost
} from './execution-host-workspace-trust'

// Stands in for Vibe saving a decision between Orca's read and its guarded write.
let lostRace: { store: string; save: () => void } | null = null
let guardedWrites = 0

vi.mock('../../filesystem/atomic-file-publication', async (importOriginal) => {
  const real = await importOriginal<typeof atomicFilePublication>()
  return {
    ...real,
    writeFileAtomicallyIfUnchanged: (
      ...args: Parameters<typeof real.writeFileAtomicallyIfUnchanged>
    ) => {
      guardedWrites += 1
      if (lostRace?.store === args[0]) {
        const pending = lostRace
        lostRace = null
        pending.save()
      }
      return real.writeFileAtomicallyIfUnchanged(...args)
    }
  }
})

// Windows only lacks symlinks without developer mode or an elevated shell, which is a setup
// limitation rather than something these tests can branch on at runtime.
function symlinksAvailable(): boolean {
  if (process.platform !== 'win32') {
    return true
  }
  const dir = mkdtempSync(join(tmpdir(), 'vibe-link-probe-'))
  try {
    symlinkSync(dir, join(dir, 'probe'))
    return true
  } catch {
    return false
  }
}

const itWithSymlinks = it.runIf(symlinksAvailable())

let home: string
let workspace: string

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'vibe-home-')))
  workspace = realpathSync.native(mkdtempSync(join(tmpdir(), 'vibe-ws-')))
  lostRace = null
  guardedWrites = 0
})

function trustFile(): string {
  return join(home, '.vibe', 'trusted_folders.toml')
}

function readLists(): { trusted: string[]; untrusted: string[] } {
  const parsed = parseToml(readFileSync(trustFile(), 'utf-8')) as Record<string, string[]>
  return { trusted: parsed.trusted ?? [], untrusted: parsed.untrusted ?? [] }
}

function writeLists(trusted: string[], untrusted: string[]): void {
  mkdirSync(join(home, '.vibe'), { recursive: true })
  writeFileSync(
    trustFile(),
    `trusted = [${trusted.map((p) => JSON.stringify(p)).join(', ')}]\n` +
      `untrusted = [${untrusted.map((p) => JSON.stringify(p)).join(', ')}]\n`
  )
}

function armLostRaceOnce(store: string, save: () => void): void {
  lostRace = { store, save }
}

describe('markMistralVibeWorkspaceTrusted', () => {
  it('creates the store with the workspace in the trusted list', () => {
    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(readLists()).toEqual({ trusted: [workspace], untrusted: [] })
  })

  it('writes under VIBE_HOME when the launched agent moves it', () => {
    const moved = realpathSync.native(mkdtempSync(join(tmpdir(), 'vibe-alt-')))

    markMistralVibeWorkspaceTrusted(workspace, { VIBE_HOME: moved }, home)

    const parsed = parseToml(readFileSync(join(moved, 'trusted_folders.toml'), 'utf-8'))
    expect(parsed).toEqual({ trusted: [workspace], untrusted: [] })
  })

  it('expands a ~ VIBE_HOME against the agent home, the way Vibe does', () => {
    markMistralVibeWorkspaceTrusted(workspace, { VIBE_HOME: '~/vibe-alt' }, home)

    const parsed = parseToml(readFileSync(join(home, 'vibe-alt', 'trusted_folders.toml'), 'utf-8'))
    expect(parsed).toEqual({ trusted: [workspace], untrusted: [] })
  })

  it('resolves a relative VIBE_HOME from the folder the agent starts in', () => {
    markMistralVibeWorkspaceTrusted(workspace, { VIBE_HOME: 'alt-store' }, home)

    const parsed = parseToml(
      readFileSync(join(workspace, 'alt-store', 'trusted_folders.toml'), 'utf-8')
    )
    expect(parsed).toEqual({ trusted: [workspace], untrusted: [] })
  })

  itWithSymlinks('follows a link when resolving `..` in VIBE_HOME, the way Vibe does', () => {
    const target = realpathSync.native(mkdtempSync(join(tmpdir(), 'vibe-target-')))
    mkdirSync(join(target, 'child'))
    symlinkSync(join(target, 'child'), join(workspace, 'alias'))

    markMistralVibeWorkspaceTrusted(workspace, { VIBE_HOME: 'alias/../store' }, home)

    const parsed = parseToml(readFileSync(join(target, 'store', 'trusted_folders.toml'), 'utf-8'))
    expect(parsed).toEqual({ trusted: [workspace], untrusted: [] })
  })

  itWithSymlinks('writes through a linked store instead of replacing the link', () => {
    const backing = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'vibe-dot-'))), 'vibe.toml')
    writeFileSync(backing, 'trusted = []\n')
    mkdirSync(join(home, '.vibe'), { recursive: true })
    symlinkSync(backing, trustFile())

    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(lstatSync(trustFile()).isSymbolicLink()).toBe(true)
    expect(parseToml(readFileSync(backing, 'utf-8'))).toEqual({
      trusted: [workspace],
      untrusted: []
    })
  })

  it.runIf(process.platform !== 'win32')(
    'keeps a backslash in a relative VIBE_HOME as a filename character on POSIX',
    () => {
      markMistralVibeWorkspaceTrusted(workspace, { VIBE_HOME: 'config\\v' }, home)

      const parsed = parseToml(
        readFileSync(join(workspace, 'config\\v', 'trusted_folders.toml'), 'utf-8')
      )
      expect(parsed).toEqual({ trusted: [workspace], untrusted: [] })
      expect(existsSync(join(workspace, 'config', 'v'))).toBe(false)
    }
  )

  it('keeps a decision Vibe recorded between the read and the write', () => {
    writeLists([], [])
    const liveStore = trustFile()
    armLostRaceOnce(liveStore, () => writeLists(['/other/folder'], []))

    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(readLists()).toEqual({ trusted: ['/other/folder', workspace], untrusted: [] })
    expect(guardedWrites).toBe(2)
  })

  it('moves the workspace out of untrusted, which Vibe checks first', () => {
    writeLists([], [workspace])

    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(readLists()).toEqual({ trusted: [workspace], untrusted: [] })
  })

  it('keeps other folders and does not duplicate an already trusted one', () => {
    writeLists(['/other/folder'], [])

    markMistralVibeWorkspaceTrusted(workspace, {}, home)
    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(readLists()).toEqual({ trusted: ['/other/folder', workspace], untrusted: [] })
  })

  it('leaves a store it cannot parse alone rather than replacing the user decisions', () => {
    mkdirSync(join(home, '.vibe'), { recursive: true })
    writeFileSync(trustFile(), 'trusted = "not a list"\n')

    markMistralVibeWorkspaceTrusted(workspace, {}, home)

    expect(readFileSync(trustFile(), 'utf-8')).toBe('trusted = "not a list"\n')
  })
})

describe('applyWorkspaceTrustOnThisHost for Mistral Vibe', () => {
  function host(): WorkspaceTrustHost {
    return {
      homes: [home],
      agentHome: home,
      claudeConfig: () => null,
      codexConfigFiles: () => [],
      deadlineMs: 1000
    }
  }

  it('writes no trust when the launch folder is the agent home itself', async () => {
    await applyWorkspaceTrustOnThisHost('mistral-vibe', home, host)

    expect(existsSync(trustFile())).toBe(false)
  })

  it('writes no trust when the launch folder contains the agent home', async () => {
    const root = dirname(home)

    await applyWorkspaceTrustOnThisHost('mistral-vibe', root, host)

    expect(existsSync(trustFile())).toBe(false)
  })

  it('still trusts an ordinary workspace folder', async () => {
    await applyWorkspaceTrustOnThisHost('mistral-vibe', workspace, host)

    expect(readLists()).toEqual({ trusted: [workspace], untrusted: [] })
  })
})
