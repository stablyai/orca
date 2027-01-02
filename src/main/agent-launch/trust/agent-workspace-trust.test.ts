import type * as NodeFs from 'node:fs'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsRace: {
  afterRead: null | ((filePath: string) => void)
  afterTempWrite: null | ((filePath: string) => void)
} = vi.hoisted(() => ({
  afterRead: null,
  afterTempWrite: null
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const runAfterRead = (filePath: unknown): void => {
    if (typeof filePath === 'string' && fsRace.afterRead) {
      const hook = fsRace.afterRead
      hook(filePath)
    }
  }
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) => {
      const present = actual.existsSync(path)
      if (!present) {
        runAfterRead(path)
      }
      return present
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      try {
        const result = actual.readFileSync(...args)
        runAfterRead(args[0])
        return result
      } catch (error) {
        runAfterRead(args[0])
        throw error
      }
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      actual.writeFileSync(...args)
      if (typeof args[0] === 'string' && args[0].endsWith('.tmp') && fsRace.afterTempWrite) {
        const hook = fsRace.afterTempWrite
        hook(args[0])
      }
    }
  }
})

import { applyAgentWorkspaceTrust } from './agent-workspace-trust'
import { markAntigravityWorkspaceTrusted, markCopilotFolderTrusted } from './agent-trust-presets'
import { getAntigravityTrustLedgerPath } from './antigravity-workspace-trust-ownership'
import { listAntigravityTrustOwnedConfigs } from './antigravity-workspace-trust-removal'
import { toClaudeTrustKey } from '../../claude/configuration/claude-folder-trust-file'
import { markQoderWorkspaceTrusted } from '../../qoder/workspace-trust'
import { markQwenWorkspaceTrusted } from '../../qwen-code/workspace-trust'

const tempDirs: string[] = []
const keyStyle = process.platform === 'win32' ? 'win32' : 'posix'

afterEach(() => {
  fsRace.afterRead = null
  fsRace.afterTempWrite = null
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

function makeLinkedWorktree(
  mainRepo: string,
  worktreeDir: string,
  commonDir = join(mainRepo, '.git')
): void {
  const adminDir = join(commonDir, 'worktrees', 'wt')
  mkdirSync(adminDir, { recursive: true })
  mkdirSync(join(commonDir, 'objects'), { recursive: true })
  writeFileSync(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(worktreeDir, { recursive: true })
  const dotGit = join(worktreeDir, '.git')
  writeFileSync(dotGit, `gitdir: ${adminDir}\n`)
  writeFileSync(join(adminDir, 'commondir'), '../..\n')
  writeFileSync(join(adminDir, 'gitdir'), `${dotGit}\n`)
}

describe('applyAgentWorkspaceTrust', () => {
  it('trusts the main checkout or bare common dir for valid linked worktrees, rejecting homes and forged pointers', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-claude-trust-wt-')))
    tempDirs.push(dir)
    const childHome = join(dir, 'home')
    const mainRepo = join(dir, 'main-repo')
    const wt = join(dir, 'linked-wt')
    const bareRepo = join(dir, 'bare.git')
    const bareWt = join(dir, 'bare-wt')
    const homeWt = join(dir, 'home-wt')
    const forgedParent = join(dir, 'forged-parent')
    const forgedDir = join(forgedParent, 'child')
    const forgedWorktreesParent = join(dir, 'forged-wt-parent')
    const forgedWorktree = join(forgedWorktreesParent, 'worktrees', 'untrusted')
    mkdirSync(childHome)
    makeLinkedWorktree(mainRepo, wt)
    makeLinkedWorktree(bareRepo, bareWt, bareRepo)
    makeLinkedWorktree(childHome, homeWt)
    mkdirSync(join(forgedDir, '.meta'), { recursive: true })
    writeFileSync(join(forgedDir, '.git'), 'gitdir: .meta\n')
    writeFileSync(join(forgedDir, '.meta', 'commondir'), '../..\n')
    mkdirSync(forgedWorktree, { recursive: true })
    writeFileSync(join(forgedWorktree, '.git'), 'gitdir: .\n')
    writeFileSync(join(forgedWorktree, 'commondir'), '../..\n')
    writeFileSync(join(forgedWorktree, 'gitdir'), '.git\n')

    const wtKey = toClaudeTrustKey(wt, keyStyle)
    const mainKey = toClaudeTrustKey(mainRepo, keyStyle)
    const bareWtKey = toClaudeTrustKey(bareWt, keyStyle)
    const bareKey = toClaudeTrustKey(bareRepo, keyStyle)
    const homeWtKey = toClaudeTrustKey(homeWt, keyStyle)
    const homeKey = toClaudeTrustKey(childHome, keyStyle)
    const forgedKey = toClaudeTrustKey(forgedDir, keyStyle)
    const forgedParentKey = toClaudeTrustKey(forgedParent, keyStyle)
    const forgedWorktreeKey = toClaudeTrustKey(forgedWorktree, keyStyle)
    const forgedWorktreesParentKey = toClaudeTrustKey(forgedWorktreesParent, keyStyle)

    // Pre-seed only the worktree key (as older Orca did); mainRepo must still be added.
    writeFileSync(
      join(childHome, '.claude.json'),
      JSON.stringify({ projects: { [wtKey]: { hasTrustDialogAccepted: true } } }),
      { mode: 0o600 }
    )
    const ctx = {
      env: { HOME: childHome, USERPROFILE: childHome },
      envIsComplete: true,
      claudeAuth: null,
      wslDistro: null,
      connectionId: null
    } as const

    await applyAgentWorkspaceTrust('claude', wt, ctx)
    await applyAgentWorkspaceTrust('claude', bareWt, ctx)
    await applyAgentWorkspaceTrust('claude', homeWt, ctx)
    await applyAgentWorkspaceTrust('claude', forgedDir, ctx)
    await applyAgentWorkspaceTrust('claude', forgedWorktree, ctx)

    const projects = JSON.parse(readFileSync(join(childHome, '.claude.json'), 'utf-8')).projects
    expect(projects[wtKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[mainKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[bareWtKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[bareKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[homeWtKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[homeKey]).toBeUndefined()
    expect(projects[forgedKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[forgedParentKey]).toBeUndefined()
    expect(projects[forgedWorktreeKey]).toEqual({ hasTrustDialogAccepted: true })
    expect(projects[forgedWorktreesParentKey]).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinked .git files and symlinked commondir pointers',
    async () => {
      const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-claude-trust-sym-')))
      tempDirs.push(dir)
      const childHome = join(dir, 'home')
      const victimRepo = join(dir, 'victim-repo')
      const victimWt = join(dir, 'victim-wt')
      const symGitWorkspace = join(dir, 'sym-git-ws')
      const symlinkedCommonDirWorkspace = join(dir, 'symlink-commondir-ws')
      mkdirSync(childHome)
      makeLinkedWorktree(victimRepo, victimWt)
      mkdirSync(symGitWorkspace)
      symlinkSync(join(victimWt, '.git'), join(symGitWorkspace, '.git'))

      const fakeAdmin = join(symlinkedCommonDirWorkspace, 'worktrees', 'wt')
      mkdirSync(fakeAdmin, { recursive: true })
      symlinkSync(join(victimRepo, '.git'), join(symlinkedCommonDirWorkspace, 'sym'))
      writeFileSync(join(symlinkedCommonDirWorkspace, '.git'), `gitdir: ${fakeAdmin}\n`)
      writeFileSync(join(fakeAdmin, 'commondir'), `${join(symlinkedCommonDirWorkspace, 'sym')}\n`)
      writeFileSync(join(fakeAdmin, 'gitdir'), `${join(symlinkedCommonDirWorkspace, '.git')}\n`)

      const ctx = {
        env: { HOME: childHome, USERPROFILE: childHome },
        envIsComplete: true,
        claudeAuth: null,
        wslDistro: null,
        connectionId: null
      } as const

      await applyAgentWorkspaceTrust('claude', symGitWorkspace, ctx)
      await applyAgentWorkspaceTrust('claude', symlinkedCommonDirWorkspace, ctx)

      if (process.platform === 'linux') {
        const nfcWt = join(dir, 'caf\u00e9')
        const nfdAttacker = join(dir, 'cafe\u0301')
        const nfcRepo = join(dir, 'nfc-victim-repo')
        makeLinkedWorktree(nfcRepo, nfcWt)
        mkdirSync(nfdAttacker)
        writeFileSync(
          join(nfdAttacker, '.git'),
          `gitdir: ${join(nfcRepo, '.git', 'worktrees', 'wt')}\n`
        )
        await applyAgentWorkspaceTrust('claude', nfdAttacker, ctx)
        const projects = JSON.parse(readFileSync(join(childHome, '.claude.json'), 'utf-8')).projects
        expect(projects[toClaudeTrustKey(nfcRepo, keyStyle)]).toBeUndefined()
      }

      const projects = JSON.parse(readFileSync(join(childHome, '.claude.json'), 'utf-8')).projects
      expect(projects[toClaudeTrustKey(victimRepo, keyStyle)]).toBeUndefined()
    }
  )
})

function armOnceAfterRead(targetPath: string, onRace: () => void): void {
  fsRace.afterRead = (filePath) => {
    if (filePath === targetPath) {
      fsRace.afterRead = null
      onRace()
    }
  }
}

function armOnceAfterTempWrite(targetDir: string, onRace: () => void): void {
  fsRace.afterTempWrite = (filePath) => {
    if (dirname(filePath) === targetDir) {
      fsRace.afterTempWrite = null
      onRace()
    }
  }
}

describe('preflightTrust CAS guards (#18092)', () => {
  it('markCopilotFolderTrusted aborts on concurrent edit or creation and never writes a .bak copy of tokens', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-copilot-cas-')))
    tempDirs.push(dir)
    const home = join(dir, 'home')
    const workspace = join(dir, 'ws')
    const configDir = join(home, '.copilot')
    const configPath = join(configDir, 'config.json')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workspace)

    // 1. Concurrent modification of an existing config holding copilotTokens.
    writeFileSync(configPath, '{"trustedFolders":["/old"]}\n', { mode: 0o600 })
    const externalEdit = '{"trustedFolders":["/old"],"copilotTokens":{"gh":"secret-rotated"}}\n'
    armOnceAfterRead(configPath, () => {
      writeFileSync(configPath, externalEdit, { mode: 0o600 })
    })
    markCopilotFolderTrusted(workspace, home)
    expect(readFileSync(configPath, 'utf-8')).toBe(externalEdit)
    expect(readdirSync(configDir)).toEqual(['config.json'])

    // 2. Late modification landing after the temp file is staged, right before rename.
    const lateEdit = '{"trustedFolders":["/old"],"copilotTokens":{"gh":"late-token"}}\n'
    armOnceAfterTempWrite(configDir, () => {
      writeFileSync(configPath, lateEdit, { mode: 0o600 })
    })
    markCopilotFolderTrusted(workspace, home)
    expect(readFileSync(configPath, 'utf-8')).toBe(lateEdit)
    expect(readdirSync(configDir)).toEqual(['config.json'])

    // 3. Normal update succeeds with 0600 and still creates no .bak file.
    markCopilotFolderTrusted(workspace, home)
    expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual({
      trustedFolders: ['/old', workspace],
      copilotTokens: { gh: 'late-token' }
    })
    expect(readdirSync(configDir)).toEqual(['config.json'])
    if (process.platform !== 'win32') {
      expect(statSync(configPath).mode & 0o777).toBe(0o600)
    }

    // 4. Concurrent creation when config.json was absent at read time.
    const freshHome = join(dir, 'fresh-home')
    const freshConfigDir = join(freshHome, '.copilot')
    const freshConfigPath = join(freshConfigDir, 'config.json')
    const externalCreate = '{"copilotTokens":{"gh":"created-first"}}\n'
    armOnceAfterRead(freshConfigPath, () => {
      mkdirSync(freshConfigDir, { recursive: true })
      writeFileSync(freshConfigPath, externalCreate, { mode: 0o600 })
    })
    markCopilotFolderTrusted(workspace, freshHome)
    expect(readFileSync(freshConfigPath, 'utf-8')).toBe(externalCreate)
    expect(readdirSync(freshConfigDir)).toEqual(['config.json'])
  })

  it('markAntigravityWorkspaceTrusted aborts without clobbering or recording ownership on concurrent edit, creation, or identical external write', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-antigravity-cas-')))
    tempDirs.push(dir)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(dir, 'user-data'))
    const home = join(dir, 'home')
    const workspace = join(dir, 'ws')
    const configDir = join(home, '.gemini', 'antigravity-cli')
    const configPath = join(configDir, 'settings.json')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workspace)

    // 1. Concurrent modification of an existing settings.json.
    writeFileSync(configPath, '{"theme":"light"}\n')
    const externalEdit = '{"theme":"dark","agentKey":"keep"}\n'
    armOnceAfterRead(configPath, () => {
      writeFileSync(configPath, externalEdit)
    })
    markAntigravityWorkspaceTrusted(workspace, home)
    expect(readFileSync(configPath, 'utf-8')).toBe(externalEdit)
    expect(listAntigravityTrustOwnedConfigs(getAntigravityTrustLedgerPath(), workspace)).toEqual([])
    expect(readdirSync(configDir)).toEqual(['settings.json'])

    // 2. Concurrent write of byte-identical trust content must not claim Orca ownership.
    writeFileSync(configPath, '{"theme":"dark"}\n')
    const userWroteSame = `${JSON.stringify({ theme: 'dark', trustedWorkspaces: [workspace] }, null, 2)}\n`
    armOnceAfterRead(configPath, () => {
      writeFileSync(configPath, userWroteSame)
    })
    markAntigravityWorkspaceTrusted(workspace, home)
    expect(readFileSync(configPath, 'utf-8')).toBe(userWroteSame)
    expect(listAntigravityTrustOwnedConfigs(getAntigravityTrustLedgerPath(), workspace)).toEqual([])

    // 3. Non-object JSON settings file is left untouched.
    writeFileSync(configPath, '["not-an-object"]\n')
    markAntigravityWorkspaceTrusted(workspace, home)
    expect(readFileSync(configPath, 'utf-8')).toBe('["not-an-object"]\n')
    expect(listAntigravityTrustOwnedConfigs(getAntigravityTrustLedgerPath(), workspace)).toEqual([])

    // 4. Concurrent creation when settings.json was absent at read time.
    const freshHome = join(dir, 'fresh-home')
    const freshConfigDir = join(freshHome, '.gemini', 'antigravity-cli')
    const freshConfigPath = join(freshConfigDir, 'settings.json')
    const externalCreate = '{"createdByAgent":true}\n'
    armOnceAfterRead(freshConfigPath, () => {
      mkdirSync(freshConfigDir, { recursive: true })
      writeFileSync(freshConfigPath, externalCreate)
    })
    markAntigravityWorkspaceTrusted(workspace, freshHome)
    expect(readFileSync(freshConfigPath, 'utf-8')).toBe(externalCreate)
    expect(listAntigravityTrustOwnedConfigs(getAntigravityTrustLedgerPath(), workspace)).toEqual([])

    // 5. Normal write succeeds, creates no .bak, and records ownership.
    const cleanHome = join(dir, 'clean-home')
    const cleanConfigDir = join(cleanHome, '.gemini', 'antigravity-cli')
    const cleanConfigPath = join(cleanConfigDir, 'settings.json')
    markAntigravityWorkspaceTrusted(workspace, cleanHome)
    expect(JSON.parse(readFileSync(cleanConfigPath, 'utf-8'))).toEqual({
      trustedWorkspaces: [workspace]
    })
    expect(readdirSync(cleanConfigDir)).toEqual(['settings.json'])
    expect(listAntigravityTrustOwnedConfigs(getAntigravityTrustLedgerPath(), workspace)).toEqual([
      cleanConfigPath
    ])

    // 6. Symlinked settings.json keeps the symlink and updates its target atomically.
    if (process.platform !== 'win32') {
      const linkHome = join(dir, 'link-home')
      const linkConfigDir = join(linkHome, '.gemini', 'antigravity-cli')
      const linkConfigPath = join(linkConfigDir, 'settings.json')
      const dotfilesTarget = join(dir, 'dotfiles-antigravity-settings.json')
      mkdirSync(linkConfigDir, { recursive: true })
      writeFileSync(dotfilesTarget, '{"theme":"dark"}\n', { mode: 0o600 })
      symlinkSync(dotfilesTarget, linkConfigPath)
      markAntigravityWorkspaceTrusted(workspace, linkHome)
      expect(lstatSync(linkConfigPath).isSymbolicLink()).toBe(true)
      expect(JSON.parse(readFileSync(dotfilesTarget, 'utf-8'))).toEqual({
        theme: 'dark',
        trustedWorkspaces: [workspace]
      })
      expect(statSync(dotfilesTarget).mode & 0o777).toBe(0o600)
    }
  })

  it('markQoderWorkspaceTrusted preserves concurrent edits and creations without rotating .bak', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-qoder-cas-')))
    tempDirs.push(dir)
    const home = join(dir, 'home')
    const workspace = join(dir, 'ws')
    mkdirSync(workspace)

    // Existing .qoder/settings.json modified concurrently.
    const qoderDir = join(home, '.qoder')
    const qoderConfig = join(qoderDir, 'settings.json')
    mkdirSync(qoderDir, { recursive: true })
    writeFileSync(qoderConfig, '{"model":"before"}\n')
    writeFileSync(`${qoderConfig}.bak`, '{"priorBak":true}\n')
    const externalEdit = '{"model":"after","sentinel_race":"kept"}\n'
    armOnceAfterRead(qoderConfig, () => {
      writeFileSync(qoderConfig, externalEdit)
    })
    markQoderWorkspaceTrusted(workspace, {}, home, '.qoder')
    expect(readFileSync(qoderConfig, 'utf-8')).toBe(externalEdit)
    expect(readFileSync(`${qoderConfig}.bak`, 'utf-8')).toBe('{"priorBak":true}\n')

    // Absent .qoder-cn/settings.json created concurrently.
    const qoderCnDir = join(home, '.qoder-cn')
    const qoderCnConfig = join(qoderCnDir, 'settings.json')
    const externalCreate = '{"sentinel_race":"created"}\n'
    armOnceAfterRead(qoderCnConfig, () => {
      mkdirSync(qoderCnDir, { recursive: true })
      writeFileSync(qoderCnConfig, externalCreate)
    })
    markQoderWorkspaceTrusted(workspace, {}, home, '.qoder-cn')
    expect(readFileSync(qoderCnConfig, 'utf-8')).toBe(externalCreate)
  })

  it('markQwenWorkspaceTrusted preserves concurrent edits and creations', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-qwen-cas-')))
    tempDirs.push(dir)
    const home = join(dir, 'home')
    const workspace = join(dir, 'ws')
    mkdirSync(workspace)

    // Existing ~/.qwen/settings.json modified concurrently.
    const qwenDir = join(home, '.qwen')
    const qwenConfig = join(qwenDir, 'settings.json')
    mkdirSync(qwenDir, { recursive: true })
    writeFileSync(qwenConfig, '// comment\n{"theme":"light"}\n')
    const externalEdit = '// comment\n{"theme":"dark","sentinel_race":"kept"}\n'
    armOnceAfterRead(qwenConfig, () => {
      writeFileSync(qwenConfig, externalEdit)
    })
    markQwenWorkspaceTrusted(workspace, {}, home)
    expect(readFileSync(qwenConfig, 'utf-8')).toBe(externalEdit)

    // Absent ~/.qwen/settings.json created concurrently.
    const freshHome = join(dir, 'fresh-home')
    const freshQwenDir = join(freshHome, '.qwen')
    const freshQwenConfig = join(freshQwenDir, 'settings.json')
    const externalCreate = '{"sentinel_race":"created"}\n'
    armOnceAfterRead(freshQwenConfig, () => {
      mkdirSync(freshQwenDir, { recursive: true })
      writeFileSync(freshQwenConfig, externalCreate)
    })
    markQwenWorkspaceTrusted(workspace, {}, freshHome)
    expect(readFileSync(freshQwenConfig, 'utf-8')).toBe(externalCreate)
  })
})
