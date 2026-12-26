import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { createAntigravityFileCredentialBackend } from '../../antigravity/credentials/native-file-credentials'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT } from '../../antigravity/credentials/native-file-credential-stage'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
  storedAccount,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'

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

const weekly = RESET + 48 * 3_600_000
const at = RESET + 12 * 60_000

const bucket = (id: string, usedPercent: number) => ({
  id,
  name: id,
  usedPercent,
  windowMinutes: 300,
  resetsAt: weekly,
  resetDescription: null
})
const usage = {
  provider: 'antigravity' as const,
  session: null,
  weekly: null,
  buckets: [bucket('gemini-5h', 0), bucket('gemini-weekly', 64)],
  updatedAt: at,
  error: null,
  status: 'ok' as const
}

it('returns to an account whose quota came back before its saved reset', async () => {
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE, usage), storedAccount('b', DESTINATION)]
  })
  const first = await h.makeCut('chat-a', 'a', 'gemini-4-neon-high', weekly)
  expect(await h.runSwitch([first])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.settings().accountCooldownRefusedAt?.antigravity).toEqual({
    'v1:m:a:a.gemini': first.cut.turnEndedAt
  })
  const second = await h.makeCut('chat-b', 'b', 'gemini-4-neon-high', weekly)
  second.cut.turnEndedAt = at - 1
  expect(await h.runSwitch([second], at)).toMatchObject({ movedTo: 'a@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('a')
  const hold = switchTargetHold('antigravity', h.settings, () => ({
    cachedAccountUsage: () => new Map(),
    cachedAntigravityAccounts: () => [
      { accountId: 'a', email: null, active: true, rateLimits: usage }
    ],
    cachedUsageRevision: () => 1
  }))
  expect(hold('a', 'gemini', at)).toBeUndefined()
})

it('keeps a recovered account blocked after it refuses the stop that moved to it', async () => {
  const b = storedAccount('b', DESTINATION, usage)
  const h = await createAgyHarness({ accounts: [storedAccount('a', SOURCE), b] })
  Object.assign(h.settings(), {
    accountCooldowns: { antigravity: { 'v1:m:b:a.gemini': weekly } },
    accountCooldownRefusedAt: { antigravity: { 'v1:m:b:a.gemini': RESET } }
  })
  const stop = await h.makeCut('chat-a', 'a', undefined, weekly)
  expect(await h.runSwitch([stop], at)).toMatchObject({ movedTo: 'b@example.invalid' })

  const refusedAt = at + 60_000
  const onward = {
    accountId: 'b',
    signedOutAt: refusedAt,
    cause: 'quota' as const,
    resetsAt: weekly
  }
  expect(await h.runSwitch([{ ...stop, launchedAccountId: 'b', onward }], refusedAt)).toMatchObject(
    { reasons: [{ reason: 'no-other-account' }] }
  )
  expect(
    resolveAgySwitchCandidate(
      [{ account: b }],
      h.settings(),
      'all',
      { runtime: 'host', wslDistro: null },
      refusedAt,
      STALE_THRESHOLD_MS
    )
  ).toEqual({ reason: 'all-cooling-down' })
})
