import * as fs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as files from '../../antigravity/antigravity-private-file'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import * as profiles from '../../antigravity/profiles/antigravity-profile-paths'
import { handleCodexProjectTrustRequest } from '../../codex/trust/project-trust/codex-project-trust-worker-entry'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'
import { applyAgentWorkspaceTrust } from './agent-workspace-trust'
import {
  grantManagedAntigravityWorkspaceTrust,
  managedAntigravitySettingsPath
} from './antigravity-profile-trust'
import { removeOrcaCreatedAntigravityTrust } from './antigravity-workspace-trust-removal'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'

let profileUserDataDir = ''
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profileUserDataDir
}))
vi.mock('../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => profileUserDataDir
}))

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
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

function makeProfile(id: string) {
  const userDataDir = profileUserDataDir
  const profileDir = profiles.antigravityProfileDir(userDataDir, id)
  const appDir = join(profileDir, 'antigravity-cli')
  fs.mkdirSync(appDir, { recursive: true, mode: 0o700 })
  return { profileDir, settingsPath: managedAntigravitySettingsPath(userDataDir, id) }
}

const writeJson = (path: string, value: unknown, prefix = '') =>
  writeFileSync(path, `${prefix}${JSON.stringify(value)}`, { mode: 0o600 })

describe('isolated Antigravity profile trust grant and worker removal', () => {
  beforeEach(() => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
    profileUserDataDir = mkdtempSync(join(tmpdir(), 'orca-trust-'))
    tempDirs.push(profileUserDataDir)
    vi.stubEnv('HOME', profileUserDataDir)
    vi.stubEnv('USERPROFILE', profileUserDataDir)
  })

  it('routes trust to the execution host or the selected local profile', async () => {
    const home = profileUserDataDir
    const ws = join(home, 'project')
    fs.mkdirSync(ws)
    const profA = makeProfile('acctA')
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
    expect(await grant({ connectionId: 'ssh-1' })).toEqual({
      agentWorkspaceTrust: { workspacePath: ws }
    })
    expect(fs.existsSync(join(home, '.gemini'))).toBe(false)
    await grant({})
    const settings = join(home, '.gemini', 'antigravity-cli', 'settings.json')
    expect(JSON.parse(readFileSync(settings, 'utf8')).trustedWorkspaces).toEqual([
      fs.realpathSync(ws)
    ])
    expect(readFileSync(profA.settingsPath, 'utf8')).toBe(original)
    await grant({ antigravityManagedRoute: routeA })
    expect(JSON.parse(readFileSync(profA.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: ['/user/keep', ws],
      theme: 'dark'
    })
  })

  it('leaves invalid bytes, oversized output and externally aliased settings untouched', async () => {
    const home = profileUserDataDir
    const { profileDir, settingsPath } = makeProfile('id')
    const args = { userDataDir: home, accountId: 'id', profileDir, workspacePath: home }
    const grant = () => grantManagedAntigravityWorkspaceTrust(args)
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
    fs.mkdirSync(join(home, '.gemini'))
    fs.symlinkSync(
      join(profileDir, 'antigravity-cli'),
      join(home, '.gemini', 'antigravity-cli'),
      'junction'
    )
    await expect(grant()).rejects.toThrow(/alias/)
    expect(readFileSync(settingsPath, 'utf8')).toBe('{}')
  })

  it('removes host and verified profile entries while retaining unrelated and tampered rows', async () => {
    const u = profileUserDataDir
    const led = join(u, 'ledger.json')
    const ws = join(u, 'worktree')
    const extDir = join(u, 'external')
    fs.mkdirSync(extDir)
    const [pA, pB, pPend, pHard, pBad] = ['AcctA', 'B', 'pending', 'hard', 'bad'].map(makeProfile)
    const ext = join(extDir, 'settings.json')
    const local = join(u, '.gemini', 'antigravity-cli')
    fs.mkdirSync(local, { recursive: true })
    const host = join(local, 'settings.json')
    writeJson(host, { trustedWorkspaces: [ws, '/user'] })
    const victim = join(u, 'hardlink-victim.json')
    fs.symlinkSync(join(u, 'external'), profiles.antigravityProfileDir(u, 'AcctLink'))
    writeJson(ext, { trustedWorkspaces: [ws] })
    writeJson(pA.settingsPath, { trustedWorkspaces: ['/user/kept', ws], model: 'a' })
    writeJson(pB.settingsPath, { trustedWorkspaces: [`${ws}-edited`] })
    writeJson(pPend.settingsPath, { trustedWorkspaces: [ws] })
    writeJson(profiles.pendingPath(pPend.profileDir), { accountId: 'pending' })
    writeJson(victim, { trustedWorkspaces: [ws] })
    fs.linkSync(victim, pHard.settingsPath)
    writeFileSync(pBad.settingsPath, '{broken json', { mode: 0o600 })

    const gone = managedAntigravitySettingsPath(u, 'AcctGone')
    const alias = (id: string) => managedAntigravitySettingsPath(u, id)
    const unsafe = [pB, pPend, pHard, pBad].map((p) => p.settingsPath)
    const kept = [ext, alias('accta'), alias('AcctLink'), ...unsafe]
    const ledger = createAgentTrustOwnershipLedger(() => led, resolve)
    for (const cfg of [host, pA.settingsPath, gone, ...kept]) {
      ledger.record(cfg, ws, ws)
    }
    const root = join(u, 'antigravity-profiles')
    const { privateEntry } = files
    const frozen = await privateEntry(root)
    vi.spyOn(files, 'privateEntry').mockImplementation(async (path) =>
      path === root ? frozen : privateEntry(path)
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const request = { id: 2, workspacePath: ws, ledgerPath: led }
    const kind = 'removeAntigravityProfileOwned'
    const req = (profileUserDataDir: string) =>
      handleCodexProjectTrustRequest({ kind, ...request, profileUserDataDir })
    const legacy = { kind: 'removeAntigravityOwned' as const, ...request }
    expect((await handleCodexProjectTrustRequest(legacy)).ok).toBe(false)
    expect((await req('//server/share')).ok).toBe(false)
    expect((await req('relative/not-allowed')).ok).toBe(false)
    expect(await req(u)).toEqual({ id: 2, ok: true })

    expect(JSON.parse(readFileSync(host, 'utf8')).trustedWorkspaces).toEqual(['/user'])
    expect(JSON.parse(readFileSync(pA.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: ['/user/kept'],
      model: 'a'
    })
    expect(JSON.parse(readFileSync(pB.settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [`${ws}-edited`]
    })
    expect(fs.existsSync(profiles.antigravityProfileDir(u, 'AcctGone'))).toBe(false)
    for (const cfg of [pA.settingsPath, gone]) {
      expect(ledger.getWritten(cfg, ws)).toBeNull()
    }
    for (const cfg of [ext, victim, pPend.settingsPath]) {
      expect(JSON.parse(readFileSync(cfg, 'utf8')).trustedWorkspaces).toEqual([ws])
    }
    expect(readFileSync(pBad.settingsPath, 'utf8')).toBe('{broken json')
    for (const cfg of kept) {
      expect(ledger.getWritten(cfg, ws)).toBe(ws)
    }
    writeJson(makeProfile('AcctGone').settingsPath, { trustedWorkspaces: [ws] })
    ledger.record(gone, ws, ws)
    await req(u)
    expect(JSON.parse(readFileSync(gone, 'utf8')).trustedWorkspaces).toEqual([])
  })
})
