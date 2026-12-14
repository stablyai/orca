import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { ManagedDataAccountService } from '../../managed-data-accounts/service'
import { readMiniMaxApiKey, saveMiniMaxApiKey } from '../../minimax/minimax-api-key-store'
import { readZcodePlanApiKey } from '../../zcode/zcode-plan-api-key-store'
import {
  createHostUsageKeySlots,
  importDevinStaticProfilesV1,
  importUsageKeysV1,
  projectUsageKeysAndDevinV1
} from './account-roster-static-keys'

let fakeHome = tmpdir()
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => fakeHome }
})

const roots: string[] = []
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-static-keys-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

const ID_ACTIVE = '11111111-abcd-4111-8111-111111111111'
const ID_INACTIVE = '22222222-2222-4222-8222-222222222222'
const ID_EXISTING = '33333333-3333-4333-8333-333333333333'

describe('PR 4 usage keys and Devin static transfer', () => {
  it('projects only active non-signed-out Devin key and real MiniMax/Z.AI API keys, rejecting cookies, inactive/signed-out profiles, extra TOML, and intermediate symlinks', async () => {
    fakeHome = makeRoot()
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
      describeProtectionGap: () => null
    })
    // Seed real MiniMax API key + MiniMax cookie canary (cookie must never be exported).
    await saveMiniMaxApiKey('fake-mm-key')
    writeFileSync(join(fakeHome, '.orca', 'minimax-cookie.enc'), 'cookie-canary-secret')

    const srcRoot = makeRoot()
    const svc = new ManagedDataAccountService(srcRoot)
    const activeDir = join(srcRoot, 'devin', ID_ACTIVE)
    const inactiveDir = join(srcRoot, 'devin', ID_INACTIVE)
    mkdirSync(join(activeDir, 'data', 'devin'), { recursive: true, mode: 0o700 })
    mkdirSync(join(inactiveDir, 'data', 'devin'), { recursive: true, mode: 0o700 })
    writeFileSync(
      join(activeDir, 'data', 'devin', 'credentials.toml'),
      'windsurf_api_key = "fake-devin-active"\nextra_secret = "canary-extra-toml"\n'
    )
    // Inactive profile contains a symlink that would throw if opened.
    symlinkSync('/nonexistent/canary', join(inactiveDir, 'data', 'devin', 'credentials.toml'))
    await svc.runRosterOp(async ({ persist }) =>
      persist('devin', {
        accounts: [
          { id: ID_ACTIVE, label: 'Work Devin', integrations: ['devin'], createdAt: 100 },
          { id: ID_INACTIVE, label: 'Inactive Devin', integrations: ['devin'], createdAt: 200 }
        ],
        activeAccountId: ID_ACTIVE
      })
    )

    const projected = await projectUsageKeysAndDevinV1({
      devinService: svc,
      pausedDevinIds: new Set([ID_ACTIVE.toUpperCase()]),
      sections: { minimax: true, zcodePlan: true, devin: true }
    })
    expect(projected.usageKeys).toEqual({ minimaxApiKey: 'fake-mm-key' })
    expect(projected.devin).toEqual({
      accounts: [
        { id: ID_ACTIVE, label: 'Work Devin', paused: true, windsurfApiKey: 'fake-devin-active' },
        { id: ID_INACTIVE, label: 'Inactive Devin', paused: false }
      ],
      selectedIndex: 0
    })
    expect(JSON.stringify(projected)).not.toMatch(/canary-extra-toml|cookie-canary-secret/)

    // Signed-out active Devin profile is projected metadata-only (key never read).
    await svc.runRosterOp(async ({ persist }) =>
      persist('devin', {
        accounts: [
          {
            id: ID_ACTIVE,
            label: 'Work Devin',
            integrations: ['devin'],
            createdAt: 100,
            signedOutAt: 500
          }
        ],
        activeAccountId: ID_ACTIVE
      })
    )
    const signedOut = await projectUsageKeysAndDevinV1({
      devinService: svc,
      sections: { devin: true }
    })
    expect(signedOut.devin).toEqual({
      accounts: [{ id: ID_ACTIVE, label: 'Work Devin', paused: false }],
      selectedIndex: 0
    })

    // Intermediate symlink (`data` -> outside dir) is rejected.
    const badRoot = makeRoot()
    const badSvc = new ManagedDataAccountService(badRoot)
    const badDir = join(badRoot, 'devin', ID_ACTIVE)
    mkdirSync(badDir, { recursive: true, mode: 0o700 })
    symlinkSync(join(activeDir, 'data'), join(badDir, 'data'))
    await badSvc.runRosterOp(async ({ persist }) =>
      persist('devin', {
        accounts: [{ id: ID_ACTIVE, label: 'Bad', integrations: ['devin'], createdAt: 100 }],
        activeAccountId: ID_ACTIVE
      })
    )
    await expect(
      projectUsageKeysAndDevinV1({ devinService: badSvc, sections: { devin: true } })
    ).rejects.toThrow(/Unsafe Devin/)
  })

  it('imports real MiniMax and Z.AI keys create-only under store serialization without refresh, letting concurrent saves and existing seals win', async () => {
    fakeHome = makeRoot()
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
      describeProtectionGap: () => null
    })
    const rateLimits = {
      invalidateMiniMaxCredentialState: vi.fn(),
      invalidateZcodeCredentialState: vi.fn(),
      refresh: vi.fn()
    }
    const slots = createHostUsageKeySlots(rateLimits)

    // Seed Z.AI with an existing sealed-elsewhere envelope; must stay untouched.
    mkdirSync(join(fakeHome, '.orca'), { recursive: true, mode: 0o700 })
    const zaiPath = join(fakeHome, '.orca', 'zcode-plan-api-key.enc')
    writeFileSync(zaiPath, 'orca-zcode-plan-api-key:v1:encrypted:b3RoZXItYXBw')

    // Concurrent destination save on MiniMax wins over import.
    const destSave = saveMiniMaxApiKey('destination-winner-key')
    const imp = importUsageKeysV1(
      { minimaxApiKey: 'imported-mm-key', zcodePlanApiKey: 'imported-zai-key' },
      { hasUsagePoller: true, ...slots }
    )
    const [, res] = await Promise.all([destSave, imp])
    expect(await readMiniMaxApiKey()).toBe('destination-winner-key')
    expect(res.minimax).toMatchObject({ status: 'kept', reason: 'occupied' })
    expect(res.zcodePlan).toMatchObject({ status: 'kept', reason: 'occupied' })
    expect(readFileSync(zaiPath, 'utf8')).toBe('orca-zcode-plan-api-key:v1:encrypted:b3RoZXItYXBw')
    expect(rateLimits.invalidateMiniMaxCredentialState).not.toHaveBeenCalled()
    expect(rateLimits.refresh).not.toHaveBeenCalled()

    // Fresh host saves both keys and invalidates local cache only (no refresh).
    fakeHome = makeRoot()
    const added = await importUsageKeysV1(
      { minimaxApiKey: 'fresh-mm-key', zcodePlanApiKey: 'fresh-zai-key' },
      { hasUsagePoller: true, ...slots }
    )
    expect(added.minimax).toEqual({ status: 'added', protection: 'sealed' })
    expect(added.zcodePlan).toEqual({ status: 'added', protection: 'sealed' })
    expect(await readMiniMaxApiKey()).toBe('fresh-mm-key')
    expect(await readZcodePlanApiKey()).toBe('fresh-zai-key')
    expect(rateLimits.invalidateMiniMaxCredentialState).toHaveBeenCalledTimes(1)
    expect(rateLimits.invalidateZcodeCredentialState).toHaveBeenCalledTimes(1)
    expect(rateLimits.refresh).not.toHaveBeenCalled()

    const noPoller = await importUsageKeysV1(
      { minimaxApiKey: 'fresh-mm-key' },
      { hasUsagePoller: false, ...slots }
    )
    expect(noPoller.minimax).toEqual({ status: 'skipped', reason: 'noUsagePoller' })
  })

  it('imports Devin profile idempotently with exclusive dir, cleans up on pause/persist failure, and preserves dangling symlinks and existing activeAccountId', async () => {
    const dstRoot = makeRoot()
    const svc = new ManagedDataAccountService(dstRoot)
    const paused: string[] = []

    const first = await importDevinStaticProfilesV1(
      {
        accounts: [
          { id: ID_ACTIVE, label: 'Work Devin', paused: true, windsurfApiKey: 'clean-key' }
        ],
        selectedIndex: 0
      },
      { service: svc, applyPause: (id) => paused.push(id), now: () => 5000 }
    )
    expect(first.outcomes[0]).toMatchObject({ status: 'added', targetAccountId: ID_ACTIVE })
    expect(paused).toEqual([ID_ACTIVE])
    expect(svc.list('devin').activeAccountId).toBe(ID_ACTIVE)
    expect(
      readFileSync(join(dstRoot, 'devin', ID_ACTIVE, 'data', 'devin', 'credentials.toml'), 'utf8')
    ).toBe('windsurf_api_key = "clean-key"\n')

    // Repeat creates no duplicate.
    const second = await importDevinStaticProfilesV1(
      {
        accounts: [{ id: ID_ACTIVE, label: 'Work Devin', paused: false, windsurfApiKey: 'other' }]
      },
      { service: svc }
    )
    expect(second.outcomes[0]).toMatchObject({ status: 'kept', targetAccountId: ID_ACTIVE })
    expect(svc.list('devin').accounts).toHaveLength(1)

    // Dangling symlink at target dir -> unownedPath AND symlink is NOT deleted; colliding label -> ambiguousLabel.
    const danglingPath = join(dstRoot, 'devin', ID_EXISTING)
    symlinkSync('/nonexistent/target', danglingPath)
    const third = await importDevinStaticProfilesV1(
      {
        accounts: [
          { id: ID_INACTIVE, label: 'Work Devin', paused: false, windsurfApiKey: 'k1' },
          { id: ID_EXISTING, label: 'Other Label', paused: false, windsurfApiKey: 'k2' }
        ]
      },
      { service: svc }
    )
    expect(third.outcomes.map((o) => [o.status, o.reason])).toEqual([
      ['skipped', 'ambiguousLabel'],
      ['skipped', 'unownedPath']
    ])
    expect(lstatSync(danglingPath).isSymbolicLink()).toBe(true)

    // Failure in applyPause prevents publication and cleans up the newly created directory.
    const failPause = await importDevinStaticProfilesV1(
      {
        accounts: [{ id: ID_INACTIVE, label: 'Fresh Label', paused: true, windsurfApiKey: 'k3' }]
      },
      {
        service: svc,
        applyPause: () => {
          throw new Error('pause write failed')
        }
      }
    )
    expect(failPause.outcomes[0]).toMatchObject({ status: 'failed', reason: 'providerFailed' })
    expect(existsSync(join(dstRoot, 'devin', ID_INACTIVE))).toBe(false)
    expect(svc.list('devin').accounts).toHaveLength(1)
  })
})
