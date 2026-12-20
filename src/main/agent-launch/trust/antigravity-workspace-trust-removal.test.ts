import {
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
vi.mock('../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => profileUserDataDir
}))

const tempDirs: string[] = []

afterEach(() => {
  isolatedAgy = false
  vi.unstubAllEnvs()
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
  const profileDir = antigravityProfileDir(userDataDir, id)
  const appDir = join(profileDir, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)
  mkdirSync(appDir, { recursive: true, mode: 0o700 })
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
    writeJson(profA.settingsPath, { trustedWorkspaces: ['/user/keep'], theme: 'dark' }, '\uFEFF')
    const routeA = { accountId: 'acctA', profileDir: profA.profileDir }
    const grant = (ctx: Partial<Parameters<typeof applyAgentWorkspaceTrust>[2]>) =>
      applyAgentWorkspaceTrust('antigravity', ws, {
        env: { HOME: home },
        claudeAuth: null,
        wslDistro: null,
        connectionId: null,
        ...ctx
      })
    const original = readFileSync(profA.settingsPath, 'utf8')
    for (const ctx of [
      { connectionId: 'ssh-1', antigravityManagedRoute: routeA },
      { wslDistro: 'Ubuntu', antigravityManagedRoute: routeA },
      {}
    ]) {
      expect(await grant(ctx)).toEqual({})
      expect(readFileSync(profA.settingsPath, 'utf8')).toBe(original)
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
  })

  it('leaves invalid bytes, oversized output and externally aliased settings untouched', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-alias-'))
    tempDirs.push(home)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    const { profileDir, settingsPath } = makeProfile(home, 'id')
    const grant = () =>
      grantManagedAntigravityWorkspaceTrust({
        userDataDir: home,
        accountId: 'id',
        profileDir,
        workspacePath: home
      })
    writeJson(settingsPath, { trustedWorkspaces: 'invalid' })
    await expect(grant()).rejects.toThrow(/Malformed/)
    const invalid = Buffer.from('{"x":"\xff"}', 'latin1')
    writeFileSync(settingsPath, invalid)
    await expect(grant()).rejects.toThrow(/encoded data/i)
    expect(readFileSync(settingsPath, 'latin1')).toBe('{"x":"\xff"}')
    const huge = JSON.stringify({ x: 'x'.repeat(1048560) })
    writeFileSync(settingsPath, huge)
    await expect(grant()).rejects.toThrow(/too large/)
    expect(readFileSync(settingsPath, 'utf8') === huge).toBe(true)
    writeFileSync(settingsPath, '{}')
    mkdirSync(join(home, '.gemini'))
    symlinkSync(
      join(profileDir, 'antigravity-cli'),
      join(home, '.gemini', 'antigravity-cli'),
      'junction'
    )
    await expect(grant()).rejects.toThrow(/alias/)
    expect(readFileSync(settingsPath, 'utf8')).toBe('{}')
  })

  it('removes only verified private profile entries on the worker and retains external/tampered rows', async () => {
    isolatedAgy = true
    const dir = mkdtempSync(join(tmpdir(), 'orca-agy-iso-remove-'))
    tempDirs.push(dir)
    const u = join(dir, 'userdata')
    const led = join(dir, 'ledger.json')
    const ws = join(dir, 'worktree')
    const extDir = join(dir, 'external', '.gemini', 'antigravity-cli')
    for (const d of [u, ws, extDir]) {
      mkdirSync(d, { recursive: true })
    }
    const [pA, pB, pPend, pHard, pBad] = ['AcctA', 'B', 'pending', 'hard', 'bad'].map((id) =>
      makeProfile(u, id)
    )
    const ext = join(extDir, 'settings.json')
    const victim = join(dir, 'hardlink-victim.json')
    symlinkSync(join(dir, 'external'), antigravityProfileDir(u, 'AcctLink'))
    writeJson(ext, { trustedWorkspaces: [ws] })
    writeJson(pA.settingsPath, { trustedWorkspaces: ['/user/kept', ws], model: 'a' })
    writeJson(pB.settingsPath, { trustedWorkspaces: [`${ws}-edited`] })
    writeJson(pPend.settingsPath, { trustedWorkspaces: [ws] })
    writeJson(pendingPath(pPend.profileDir), { accountId: 'pending' })
    writeJson(victim, { trustedWorkspaces: [ws] })
    linkSync(victim, pHard.settingsPath)
    writeFileSync(pBad.settingsPath, '{broken json', { mode: 0o600 })

    const other = makeProfile(u, 'Other').settingsPath
    writeJson(other, { trustedWorkspaces: [ws] })
    const gone = managedAntigravitySettingsPath(u, 'AcctGone')
    const kept = [
      pB.settingsPath,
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
    for (const cfg of [other, pA.settingsPath, gone, ...kept]) {
      ledger.record(cfg, ws, ws)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const request = { id: 2, workspacePath: ws, ledgerPath: led }
    const req = (profileUserDataDir: string) =>
      handleCodexProjectTrustRequest({
        kind: 'removeAntigravityProfileOwned',
        ...request,
        profileUserDataDir
      })
    const legacy = await handleCodexProjectTrustRequest({
      kind: 'removeAntigravityOwned',
      ...request
    })
    expect(legacy.ok).toBe(false)
    expect((await req('//server/share')).ok).toBe(false)
    expect((await req('relative/not-allowed')).ok).toBe(false)
    expect(await req(u)).toEqual({ id: 2, ok: true })
    warn.mockRestore()
    expect(JSON.parse(readFileSync(other, 'utf8')).trustedWorkspaces).toEqual([])

    expect(JSON.parse(readFileSync(pA.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: ['/user/kept'],
      model: 'a'
    })
    expect(JSON.parse(readFileSync(pB.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [`${ws}-edited`]
    })
    expect(existsSync(antigravityProfileDir(u, 'AcctGone'))).toBe(false)
    for (const cfg of [other, pA.settingsPath, gone]) {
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
