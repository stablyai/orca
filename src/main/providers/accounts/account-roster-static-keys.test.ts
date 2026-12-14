import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManagedDataAccountService } from '../../managed-data-accounts/service'
import {
  importDevinStaticProfilesV1,
  importUsageKeysV1,
  projectUsageKeysAndDevinV1,
  type StaticUsageKeySlot
} from './account-roster-static-keys'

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

const ID_ACTIVE = '11111111-1111-4111-8111-111111111111'
const ID_INACTIVE = '22222222-2222-4222-8222-222222222222'
const ID_EXISTING = '33333333-3333-4333-8333-333333333333'

describe('PR 4 usage keys and Devin static transfer', () => {
  it('projects only active non-signed-out Devin windsurf_api_key and usage API keys, ignoring cookies, inactive profiles, and extra TOML canaries', async () => {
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
    // Inactive profile contains a symlink that would throw if opened — proves inactive profiles are never read.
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
      readMiniMaxApiKey: async () => 'fake-mm-key',
      readZcodePlanApiKey: async () => 'fake-zai-key',
      devinService: svc,
      pausedDevinIds: new Set([ID_ACTIVE]),
      sections: { minimax: true, zcodePlan: true, devin: true }
    })
    expect(projected.usageKeys).toEqual({
      minimaxApiKey: 'fake-mm-key',
      zcodePlanApiKey: 'fake-zai-key'
    })
    expect(projected.devin).toEqual({
      accounts: [
        { id: ID_ACTIVE, label: 'Work Devin', paused: true, windsurfApiKey: 'fake-devin-active' }
      ],
      selectedIndex: 0
    })
    expect(JSON.stringify(projected)).not.toContain('canary-extra-toml')

    // Reject symlinked active credentials.toml.
    const badRoot = makeRoot()
    const badSvc = new ManagedDataAccountService(badRoot)
    const badDir = join(badRoot, 'devin', ID_ACTIVE)
    mkdirSync(join(badDir, 'data', 'devin'), { recursive: true, mode: 0o700 })
    symlinkSync(
      join(activeDir, 'data', 'devin', 'credentials.toml'),
      join(badDir, 'data', 'devin', 'credentials.toml')
    )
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

  it('imports usage keys create-only under lock without refresh, letting concurrent destination saves and existing seals win', async () => {
    let mmStored: string | null = null
    let mmQueue: Promise<unknown> = Promise.resolve()
    const mmInvalidate = vi.fn()
    const mmRefresh = vi.fn()
    const mmSlot: StaticUsageKeySlot = {
      runLocked: async (op) => {
        const next = mmQueue.then(op)
        mmQueue = next.catch(() => {})
        return next
      },
      isOccupied: async () => mmStored !== null,
      saveKey: async (key) => {
        mmStored = key
      },
      getProtection: async () => 'safeStorage',
      invalidateCache: mmInvalidate
    }
    const zaiSlot: StaticUsageKeySlot = {
      runLocked: async (op) => op(),
      isOccupied: async () => true, // simulates existing / sealed-elsewhere key
      saveKey: vi.fn(),
      getProtection: async () => 'sealed-elsewhere',
      invalidateCache: vi.fn()
    }

    // Concurrent destination save acquires lock first and wins.
    const destSave = mmSlot.runLocked(async () => {
      await new Promise((r) => setTimeout(r, 5))
      mmStored = 'destination-winner-key'
    })
    const imp = importUsageKeysV1(
      { minimaxApiKey: 'imported-key', zcodePlanApiKey: 'imported-zai' },
      { hasUsagePoller: true, minimax: mmSlot, zcodePlan: zaiSlot }
    )
    const [, res] = await Promise.all([destSave, imp])
    expect(mmStored).toBe('destination-winner-key')
    expect(res.minimax).toEqual({ status: 'kept', protection: 'safeStorage', reason: 'occupied' })
    expect(res.zcodePlan).toEqual({
      status: 'kept',
      protection: 'sealed-elsewhere',
      reason: 'occupied'
    })
    expect(zaiSlot.saveKey).not.toHaveBeenCalled()
    expect(mmInvalidate).not.toHaveBeenCalled()
    expect(mmRefresh).not.toHaveBeenCalled()

    // Empty slot saves without refresh and invalidates local cache only.
    mmStored = null
    const added = await importUsageKeysV1(
      { minimaxApiKey: 'fresh-mm-key' },
      { hasUsagePoller: true, minimax: mmSlot }
    )
    expect(added.minimax).toEqual({ status: 'added', protection: 'safeStorage' })
    expect(mmStored).toBe('fresh-mm-key')
    expect(mmInvalidate).toHaveBeenCalledTimes(1)

    // No poller -> skipped.
    const noPoller = await importUsageKeysV1(
      { minimaxApiKey: 'fresh-mm-key' },
      { hasUsagePoller: false, minimax: mmSlot }
    )
    expect(noPoller.minimax).toEqual({ status: 'skipped', reason: 'noUsagePoller' })
  })

  it('imports Devin profile idempotently, preserves existing activeAccountId, strips extra TOML, and refuses colliding labels and unowned paths', async () => {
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
    const written = readFileSync(
      join(dstRoot, 'devin', ID_ACTIVE, 'data', 'devin', 'credentials.toml'),
      'utf8'
    )
    expect(written).toBe('windsurf_api_key = "clean-key"\n')

    // Repeat creates no duplicate and preserves state.
    const second = await importDevinStaticProfilesV1(
      {
        accounts: [
          { id: ID_ACTIVE, label: 'Work Devin', paused: false, windsurfApiKey: 'other-key' }
        ],
        selectedIndex: 0
      },
      { service: svc }
    )
    expect(second.outcomes[0]).toMatchObject({ status: 'kept', targetAccountId: ID_ACTIVE })
    expect(svc.list('devin').accounts).toHaveLength(1)

    // Colliding label on different ID -> ambiguousLabel; pre-existing unowned dir -> unownedPath.
    mkdirSync(join(dstRoot, 'devin', ID_EXISTING), { recursive: true, mode: 0o700 })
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
    expect(svc.list('devin').activeAccountId).toBe(ID_ACTIVE)
  })
})
