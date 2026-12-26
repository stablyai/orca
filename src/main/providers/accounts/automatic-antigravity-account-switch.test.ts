import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { createAntigravityFileCredentialBackend } from '../../antigravity/credentials/native-file-credentials'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT } from '../../antigravity/credentials/native-file-credential-stage'
import { projectAntigravityUsageLimits } from '../../rate-limits/providers/antigravity/antigravity-usage-response'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
  storedAccount,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'
import { agyCooldownKey } from '../../antigravity/accounts/agy-quota-group'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'

vi.mock('../../antigravity/login/agy-login-change-watch', async (orig) => ({
  ...(await orig()),
  followAgyLoginChanges: () => ({ ready: Promise.resolve(), release: () => {} })
}))
vi.mock('../../rate-limits/providers/antigravity/antigravity-usage-host-program', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  prepareHostAntigravityRunner: vi.fn()
}))
vi.mock(
  '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage',
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    fetchInactiveAntigravityAccountUsage: vi.fn()
  })
)

const exchangeSupported =
  process.platform === 'linux' &&
  (await runProcess({ program: '/usr/bin/mv', args: ['--help'], timeoutMs: 2_000 })
    .then(
      ({ code, stdout }) =>
        code === 0 && stdout.includes('--exchange') && stdout.includes('--no-copy')
    )
    .catch(() => false))

let root: string
const createAgyHarness = (options?: Parameters<typeof createHarness>[1]) =>
  createHarness(root, options)

beforeEach(async () => {
  // Match the fixture's file-backed login on hosts with a keyring.
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  root = await mkdtemp(join(tmpdir(), 'orca-agy-automatic-'))
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(async () => {
  stopAgyHarnessRateLimits()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('lets a newer trusted room reading clear a stale group cooldown without ignoring a live block', () => {
  const target = { runtime: 'host', wslDistro: null } as const
  const now = RESET - 60_000
  const cooldowns = { [agyCooldownKey('b', 'gemini')]: RESET }
  const bucket = (id: string, usedPercent: number) => ({
    id,
    name: id,
    group: 'Gemini models',
    usedPercent,
    windowMinutes: id.endsWith('weekly') ? 10_080 : 300,
    resetsAt: RESET,
    resetDescription: null
  })
  const reading = (buckets: ReturnType<typeof bucket>[], updatedAt = now) =>
    projectAntigravityUsageLimits(
      { session: null, weekly: null, buckets, emptyQuotaNote: null },
      updatedAt
    )
  const pick = (usage?: ReturnType<typeof reading>) =>
    resolveAgySwitchCandidate(
      [{ account: storedAccount('b', DESTINATION, usage) }],
      cooldowns,
      'gemini',
      target,
      now,
      60 * 60_000,
      { isCurrent: () => true }
    )

  expect(pick(reading([bucket('gemini-weekly', 0)]))).toMatchObject({
    candidate: { accountId: 'b' }
  })
  expect(pick(reading([bucket('gemini-5h', 100), bucket('gemini-weekly', 0)]))).toEqual({
    reason: 'all-cooling-down'
  })
  expect(pick(reading([bucket('gemini-weekly', 0)], now - 2 * 60 * 60_000))).toEqual({
    reason: 'all-cooling-down'
  })
  expect(pick()).toEqual({ reason: 'all-cooling-down' })
})

it.runIf(exchangeSupported)(
  'retains an external login published after the final compare and refuses another automatic write',
  async () => {
    const path = join(root, 'token')
    const foreign = join(root, 'external')
    const kept = join(`${path}.orca-swap`, 'token')
    const backend = createAntigravityFileCredentialBackend(path)
    await writeFile(path, SOURCE, { mode: 0o600 })
    await writeFile(foreign, THIRD, { mode: 0o600 })
    await expect(
      backend.write(DESTINATION, SOURCE, () => renameSync(foreign, path))
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(DESTINATION)
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
    const publish = vi.fn()
    await expect(backend.write(SOURCE, DESTINATION, publish)).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
  }
)

it('rolls back pendingAutomaticSelection, cooldowns, and handled cuts on pre-publish conflict after beforeWrite without emitting switched', async () => {
  const onSwitched = vi.fn()
  const h = await createAgyHarness({ conflictAfterBeforeWrite: true, onSwitched })
  const cut = await h.makeCut('chat-conflict', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  expect(onSwitched).not.toHaveBeenCalled()
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  // Source-only cooldown evidence is preserved even when selection rolls back; handled cuts roll back.
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})
