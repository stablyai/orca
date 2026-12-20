import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileDir,
  pendingPath
} from '../../antigravity/profiles/antigravity-profile-paths'
import { handleCodexProjectTrustRequest } from '../../codex/trust/project-trust/codex-project-trust-worker-entry'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'
import { applyAgentWorkspaceTrust } from './agent-workspace-trust'
import {
  grantManagedAntigravityWorkspaceTrust,
  managedAntigravitySettingsPath
} from './antigravity-profile-trust'
import { removeOrcaCreatedAntigravityTrust } from './antigravity-workspace-trust-removal'
import type * as AgyShell from '../../../shared/shell/launch/agents/agy-shell-function'
import type * as CodexHomePaths from '../../codex/configuration/homes/codex-home-paths'
import { applyWorkspaceTrustOnThisHost } from './execution-host-workspace-trust'

let isolatedAgy = false
let profileUserDataDir = ''
vi.mock('../../../shared/shell/launch/agents/agy-shell-function', async (importOriginal) => {
  const actual = await importOriginal<typeof AgyShell>()
  return { ...actual, agyProfileRoutingEnabled: () => isolatedAgy }
})
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profileUserDataDir
}))
vi.mock('../../codex/configuration/homes/codex-home-paths', async (importOriginal) => {
  const actual = await importOriginal<typeof CodexHomePaths>()
  return {
    ...actual,
    getOrcaUserDataPath: () => profileUserDataDir || actual.getOrcaUserDataPath()
  }
})

const tempDirs: string[] = []

afterEach(() => {
  isolatedAgy = false
  profileUserDataDir = ''
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('removeOrcaCreatedAntigravityTrust', () => {
  it('removes the entry from a settings.json that starts with a UTF-8 BOM', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-trust-removal-'))
    tempDirs.push(dir)
    const settingsPath = join(dir, 'settings.json')
    const ledgerPath = join(dir, 'ledger.json')
    const workspace = resolve(dir, 'workspace')
    const settings = { trustedWorkspaces: ['/user/kept', workspace], otherKey: 1 }
    writeFileSync(settingsPath, `\uFEFF${JSON.stringify(settings)}`)
    createAgentTrustOwnershipLedger(
      () => ledgerPath,
      (projectPath) => resolve(projectPath)
    ).record(settingsPath, workspace, workspace)

    removeOrcaCreatedAntigravityTrust(ledgerPath, workspace)

    expect(parseJsonWithoutByteOrderMark(readFileSync(settingsPath, 'utf-8'))).toEqual({
      trustedWorkspaces: ['/user/kept'],
      otherKey: 1
    })
  })
})

function makeProfile(userDataDir: string, id: string) {
  const profilesRoot = join(userDataDir, 'antigravity-profiles')
  const profileDir = antigravityProfileDir(userDataDir, id)
  const appDir = join(profileDir, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)
  mkdirSync(appDir, { recursive: true, mode: 0o700 })
  for (const dir of [profilesRoot, profileDir, appDir]) {
    chmodSync(dir, 0o700)
  }
  return { profileDir, settingsPath: managedAntigravitySettingsPath(userDataDir, id) }
}

const writeJson = (path: string, value: unknown, prefix = '') =>
  writeFileSync(path, `${prefix}${JSON.stringify(value)}`, { mode: 0o600 })

describe('isolated Antigravity profile trust grant and worker removal', () => {
  it('grants only into committed managed profiles and short-circuits default, SSH, and WSL', async () => {
    isolatedAgy = true
    const dir = mkdtempSync(join(tmpdir(), 'orca-agy-iso-trust-'))
    tempDirs.push(dir)
    profileUserDataDir = join(dir, 'userdata')
    const home = join(dir, 'home')
    const ws = join(dir, 'project')
    for (const d of [profileUserDataDir, home, ws]) {
      mkdirSync(d, { recursive: true })
    }
    const profA = makeProfile(profileUserDataDir, 'acctA')
    const bad = makeProfile(profileUserDataDir, 'acctCorrupt')
    writeJson(profA.settingsPath, { trustedWorkspaces: ['/user/keep'], theme: 'dark' }, '\uFEFF')
    writeJson(bad.settingsPath, { trustedWorkspaces: 'not-an-array' })
    const routeA = { accountId: 'acctA', profileDir: profA.profileDir }
    const grant = (ctx: Partial<Parameters<typeof applyAgentWorkspaceTrust>[2]>) =>
      applyAgentWorkspaceTrust('antigravity', ws, {
        env: { HOME: home },
        claudeAuth: null,
        wslDistro: null,
        connectionId: null,
        ...ctx
      })
    for (const ctx of [
      { connectionId: 'ssh-1', antigravityManagedRoute: routeA },
      { wslDistro: 'Ubuntu', antigravityManagedRoute: routeA },
      {}
    ]) {
      expect(await grant(ctx)).toEqual({})
    }
    await applyWorkspaceTrustOnThisHost('antigravity', ws, () => ({
      homes: [home],
      agentHome: home,
      claudeConfig: () => null,
      codexConfigFiles: () => [],
      deadlineMs: 5_000
    }))
    expect(existsSync(join(home, '.gemini'))).toBe(false)
    await grant({ antigravityManagedRoute: routeA })
    expect(JSON.parse(readFileSync(profA.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: ['/user/keep', ws],
      theme: 'dark'
    })
    await expect(
      grantManagedAntigravityWorkspaceTrust({
        userDataDir: profileUserDataDir,
        accountId: 'acctCorrupt',
        profileDir: bad.profileDir,
        workspacePath: ws
      })
    ).rejects.toThrow(/Malformed/)
    expect(readFileSync(bad.settingsPath, 'utf8')).toBe('{"trustedWorkspaces":"not-an-array"}')
  })

  it('removes only verified private profile entries on the worker and retains external/tampered rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-agy-iso-remove-'))
    tempDirs.push(dir)
    const u = join(dir, 'userdata')
    const led = join(dir, 'ledger.json')
    const ws = join(dir, 'worktree')
    const extDir = join(dir, 'external', '.gemini', 'antigravity-cli')
    for (const d of [u, ws, extDir]) {
      mkdirSync(d, { recursive: true })
    }
    const [pA, pB, pPend, pHard, pBad] = [
      'AcctA',
      'AcctB',
      'AcctPending',
      'AcctHardlink',
      'AcctCorrupt'
    ].map((id) => makeProfile(u, id))
    const ext = join(extDir, 'settings.json')
    const victim = join(dir, 'hardlink-victim.json')
    symlinkSync(join(dir, 'external'), antigravityProfileDir(u, 'AcctLink'))
    writeJson(ext, { trustedWorkspaces: [ws] })
    writeJson(pA.settingsPath, { trustedWorkspaces: ['/user/kept', ws], model: 'a' })
    writeJson(pB.settingsPath, { trustedWorkspaces: [`${ws}-edited`] })
    writeJson(pPend.settingsPath, { trustedWorkspaces: [ws] })
    writeJson(pendingPath(pPend.profileDir), { accountId: 'AcctPending' })
    writeJson(victim, { trustedWorkspaces: [ws] })
    linkSync(victim, pHard.settingsPath)
    writeFileSync(pBad.settingsPath, '{broken json', { mode: 0o600 })

    const gone = managedAntigravitySettingsPath(u, 'AcctGone')
    const kept = [
      ext,
      managedAntigravitySettingsPath(u, 'accta'),
      managedAntigravitySettingsPath(u, 'AcctLink'),
      pPend.settingsPath,
      pHard.settingsPath,
      pBad.settingsPath
    ]
    const ledger = createAgentTrustOwnershipLedger(
      () => led,
      (p) => resolve(p)
    )
    for (const cfg of [pA.settingsPath, pB.settingsPath, gone, ...kept]) {
      ledger.record(cfg, ws, ws)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const req = (id: number, profileUserDataDir: string) =>
      handleCodexProjectTrustRequest({
        id,
        kind: 'removeAntigravityProfileOwned',
        workspacePath: ws,
        ledgerPath: led,
        profileUserDataDir
      })
    expect((await req(1, 'relative/not-allowed')).ok).toBe(false)
    expect(await req(2, u)).toEqual({ id: 2, ok: true })
    warn.mockRestore()

    expect(JSON.parse(readFileSync(pA.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: ['/user/kept'],
      model: 'a'
    })
    expect(JSON.parse(readFileSync(pB.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [`${ws}-edited`]
    })
    expect(existsSync(antigravityProfileDir(u, 'AcctGone'))).toBe(false)
    for (const cfg of [pA.settingsPath, pB.settingsPath, gone]) {
      expect(ledger.getWritten(cfg, ws)).toBeNull()
    }
    for (const cfg of [ext, victim, pPend.settingsPath]) {
      expect(JSON.parse(readFileSync(cfg, 'utf8')).trustedWorkspaces).toEqual([ws])
    }
    expect(readFileSync(pBad.settingsPath, 'utf8')).toBe('{broken json')
    for (const cfg of kept) {
      expect(ledger.getWritten(cfg, ws)).toBe(ws)
    }
  })
})
