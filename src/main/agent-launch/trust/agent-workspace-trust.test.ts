import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyAgentWorkspaceTrust } from './agent-workspace-trust'
import {
  applyAgentWorkspaceTrustToSpawn,
  structuredChatWorkspaceTrustDecision
} from './agent-workspace-trust-spawn'
import { makeRepo } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { toClaudeTrustKey } from '../../claude/configuration/claude-folder-trust-file'

const tempDirs: string[] = []
const keyStyle = process.platform === 'win32' ? 'win32' : 'posix'

afterEach(() => {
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
  it("follows the launch host's repo choice when another host's copy shares the repo id", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-trust-repo-host-')))
    tempDirs.push(dir)
    const home = join(dir, 'home')
    const repoPath = join(dir, 'repo')
    mkdirSync(home)
    mkdirSync(repoPath)
    const store = new Store({ serializedState: '{}' })
    // The other host's row comes first, so a lookup by id alone would return it.
    store.addRepo(makeRepo({ id: 'r', path: '/srv/repo', connectionId: 'box' }))
    store.addRepo(makeRepo({ id: 'r', path: repoPath }))
    store.updateRepo({ id: 'r', executionHostId: 'ssh:box' }, { agentWorkspaceTrust: 'pre-trust' })
    store.updateRepo({ id: 'r', executionHostId: 'local' }, { agentWorkspaceTrust: 'agent-asks' })

    const worktreeId = `r::${repoPath}`
    await applyAgentWorkspaceTrustToSpawn({
      launchAgent: 'claude',
      worktreeId,
      cwd: repoPath,
      store,
      isFreshLaunch: true,
      settings: store.getSettings(),
      spawnOptions: {},
      env: { HOME: home, USERPROFILE: home },
      envIsComplete: true,
      claudeAuth: null,
      wslDistro: null,
      connectionId: null
    })

    expect(existsSync(join(home, '.claude.json'))).toBe(false)
    const location = { workspaceId: worktreeId, workspaceKind: 'git-worktree' as const }
    expect(
      structuredChatWorkspaceTrustDecision({ ...location, executionHostId: 'local' }, store)
    ).toBe('agent-asks')
  })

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
