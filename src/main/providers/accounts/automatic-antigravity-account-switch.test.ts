import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../shared/settings/host-owned-settings'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { createAntigravityFileCredentialBackend } from '../../antigravity/native-file-credentials'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT } from '../../antigravity/native-file-credential-stage'
import {
  parseAntigravityUsageEnvelope,
  projectAntigravityUsageLimits
} from '../../rate-limits/providers/antigravity/antigravity-usage-response'
import { fetchInactiveAntigravityAccountUsage } from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import { prepareHostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { HostAutomaticAccountSwitchRequest } from './automatic-antigravity-account-switch'
import {
  DESTINATION,
  FOURTH,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
  stopAgyHarnessRateLimits,
  storedAccount
} from './automatic-antigravity-account-switch.test-fixture'

vi.mock('../../antigravity/agy-login-change-watch', async (orig) => ({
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
  vi.stubEnv('SSH_CONNECTION', '192.0.2.10 54000 192.0.2.20 22')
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

it('switches on any model without usage evidence and scopes cooldowns per Antigravity quota group (gemini vs 3p vs all)', async () => {
  // Two accounts [a, b]: Gemini cut on a -> switches to b and cools a:gemini.
  // Then a 3p cut on b selects a (a:3p is NOT cooling), while a Gemini cut on b does NOT select a.
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  const geminiCutOnA = await h.makeCut('chat-gemini-a', 'a', 'gemini-4-neon-high')
  const first = await h.runSwitch([geminiCutOnA])
  expect(first && !('reasons' in first) ? first.movedTo : undefined).toBe('b@example.invalid')
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'a:gemini': RESET })

  // A Gemini cut on b cannot bounce back to a while a:gemini is cooling down.
  const geminiCutOnB = await h.makeCut('chat-gemini-b', 'b', 'gemini-pro-orchestrator-argon')
  expect(await h.runSwitch([geminiCutOnB])).toMatchObject({
    reasons: [{ cut: geminiCutOnB, reason: 'all-cooling-down' }]
  })
  expect(h.vault().selectedAccountId).toBe('b')

  // A 3p (Claude) cut on b CAN select a because only a:gemini is cooling down.
  const claudeCutOnB = await h.makeCut('chat-claude-b', 'b', 'claude-opus-5-5-high')
  const second = await h.runSwitch([claudeCutOnB])
  expect(second && !('reasons' in second) ? second.movedTo : undefined).toBe('a@example.invalid')
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'a:gemini': RESET,
    'b:3p': RESET
  })

  // An unknown-model cut on a (with no resetsAt) uses conservative fixed expiry and cools a:all,
  // blocking both gemini and 3p on a; here b:3p is cooling so a:all cannot pick b for unknown model.
  const unknownCutOnA = await h.makeCut('chat-unknown-a', 'a', undefined, null)
  expect(await h.runSwitch([unknownCutOnA])).toMatchObject({
    reasons: [{ cut: unknownCutOnA, reason: 'all-cooling-down' }]
  })
})

it('uses 5-hour fallback cooldown on missing resetsAt, skips expired no-refresh backups, accepts unexpired no-refresh backups, and records all spent groups on source', async () => {
  const expiredNoRefresh = JSON.stringify({
    access_token: 'expired-tok',
    expiry: new Date(NOW - 60_000).toISOString(),
    email: 'b@example.invalid'
  })
  const unexpiredNoRefresh = JSON.stringify({
    access_token: 'valid-tok',
    expiry: new Date(NOW + 300_000).toISOString(),
    email: 'c@example.invalid'
  })
  const h = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', expiredNoRefresh),
      storedAccount('c', unexpiredNoRefresh)
    ]
  })
  const unknownCut = await h.makeCut('chat-no-reset', 'a', undefined, null)
  const claudeCut = await h.makeCut('chat-3p', 'a', 'claude-opus-5-5-high', RESET)
  const moved = await h.runSwitch([unknownCut, claudeCut])
  // Skips expired no-refresh b, picks unexpired no-refresh c, and records both a:all (5h fallback) and a:3p.
  expect(moved && !('reasons' in moved) ? moved.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'a:all': NOW - 1 + DEFAULT_ACCOUNT_COOLDOWN_MS,
    'a:3p': RESET
  })
})

it('skips vault reads for expired cuts and reads the vault once across 100 eligible cuts with no backup', async () => {
  let reads = 0
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE)],
    onVaultRead: () => {
      reads += 1
    }
  })
  const expiredCut = await h.makeCut('chat-expired', 'a', 'gemini-4-neon-high', NOW - 1)
  expect(await h.runSwitch([expiredCut])).toBeUndefined()
  expect(reads).toBe(0)

  const cuts = await Promise.all(
    Array.from({ length: 100 }, (_, i) => h.makeCut(`chat-${i}`, 'a', 'gemini-4-neon-high'))
  )
  const res = await h.runSwitch(cuts)
  expect(res && 'reasons' in res ? res.reasons : []).toHaveLength(100)
  expect(res && 'reasons' in res ? res.reasons[0].reason : undefined).toBe('no-other-account')
  expect(reads).toBe(1)
})

it('keeps pendingAutomaticSelection and cooldowns when a post-write readback times out', async () => {
  const onSwitched = vi.fn()
  const h = await createAgyHarness({ keychainReadbackTimeout: true, onSwitched })
  const cut = await h.makeCut('chat-readback-timeout', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow("The keychain didn't answer.")
  expect(onSwitched).toHaveBeenCalledTimes(1)
  expect(h.vault().pendingAutomaticSelection).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'a:gemini': RESET })
})

it('rolls back pendingAutomaticSelection, cooldowns, and handled cuts on pre-publish conflict after beforeWrite without emitting switched', async () => {
  const onSwitched = vi.fn()
  const h = await createAgyHarness({ conflictAfterBeforeWrite: true, onSwitched })
  const cut = await h.makeCut('chat-conflict', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  expect(onSwitched).not.toHaveBeenCalled()
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  expect(h.settings().accountCooldowns).toBeUndefined()
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

it('uses real agy Gemini Models / 3p bucket ids (no disabled field) only as an optional fresh destination veto', async () => {
  const realEnvelope = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0,
                reset_time: new Date(RESET).toISOString()
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.5,
                reset_time: new Date(RESET).toISOString()
              }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z'
              }
            ]
          }
        ]
      }
    }
  }
  const parsed = parseAntigravityUsageEnvelope(realEnvelope)!
  const bSpentGemini = projectAntigravityUsageLimits(parsed, NOW)
  // b has fresh reading with gemini-weekly at 0 (vetoed for gemini) and 3p-weekly at 1 (eligible for 3p); c has no reading (unknown = eligible).
  const h = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION, bSpentGemini),
      storedAccount('c', THIRD)
    ]
  })
  const geminiCut = await h.makeCut('chat-gemini', 'a', 'gemini-4-carbon-high')
  const moved = await h.runSwitch([geminiCut])
  // Skips b (vetoed by fresh gemini-weekly=0) and selects unknown c!
  expect(moved && !('reasons' in moved) ? moved.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
})

it('rolls back persisted cooldown and handled cut when credential write fails', async () => {
  const h = await createAgyHarness({ failWrite: true })
  const cut = await h.makeCut('chat-fail', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow('credential write failed')
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  expect(h.settings().accountCooldowns).toBeUndefined()
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

it('skips paused Antigravity backups, switches away from a paused active account, stops when all backups are paused, and restores on resume', async () => {
  const h = await createAgyHarness()
  // Pausing b skips it and picks c, even when active a is also paused.
  h.setPaused(['a', 'b'])
  const cutA = await h.makeCut('chat-paused-a', 'a', 'gemini-4-neon-high')
  const moved = await h.runSwitch([cutA])
  expect(moved && !('reasons' in moved) ? moved.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')

  // With both other accounts (a, b) paused, no backup is eligible.
  const cutC = await h.makeCut('chat-paused-c', 'c', 'claude-opus-5-5-high')
  expect(await h.runSwitch([cutC])).toMatchObject({
    reasons: [{ cut: cutC, reason: 'all-paused' }]
  })
  expect(h.vault().selectedAccountId).toBe('c')

  // Resuming b makes it eligible again.
  h.setPaused(['a'])
  const resumed = await h.runSwitch([cutC])
  expect(resumed && !('reasons' in resumed) ? resumed.movedTo : undefined).toBe('b@example.invalid')
  expect(h.vault().selectedAccountId).toBe('b')
})

it('reports not-signed-in and history-cannot-move skip reasons for Antigravity', async () => {
  const expired = JSON.stringify({
    access_token: 'expired-tok',
    expiry: new Date(NOW - 60_000).toISOString(),
    email: 'b@example.invalid'
  })
  const unsigned = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', expired)]
  })
  const cutUnsigned = await unsigned.makeCut('chat-unsigned', 'a', 'gemini-4-neon-high')
  expect(await unsigned.runSwitch([cutUnsigned])).toMatchObject({
    reasons: [{ cut: cutUnsigned, reason: 'not-signed-in' }]
  })

  const noHistory = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  const cutNoHistory = await noHistory.makeCut('chat-no-history', 'a', 'gemini-4-neon-high')
  await rm(join(root, '.gemini', 'antigravity-cli', 'brain', 'chat-no-history'), {
    recursive: true,
    force: true
  })
  expect(await noHistory.runSwitch([cutNoHistory])).toMatchObject({
    reasons: [{ cut: cutNoHistory, reason: 'history-cannot-move' }]
  })

  // A skipped Gemini cut's reason is preserved alongside a later 3p cut that switches to b.
  const mixed = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  mixed.settings().accountCooldowns = { antigravity: { 'b:gemini': RESET } }
  const blockedGemini = await mixed.makeCut('chat-mixed-gemini', 'a', 'gemini-4-neon-high')
  const moving3p = await mixed.makeCut('chat-mixed-3p', 'a', 'claude-opus-5-5-high')
  expect(await mixed.runSwitch([blockedGemini, moving3p])).toMatchObject({
    id: 'chat-mixed-3p',
    movedTo: 'b@example.invalid',
    handled: [moving3p],
    skippedReasons: [{ cut: blockedGemini, reason: 'all-cooling-down' }]
  })
})

function makeTerminalCut(
  id: string,
  accountId: string,
  model?: string,
  resetsAt: number | null = RESET
): HostAutomaticAccountSwitchRequest['cuts'][number] {
  return {
    id: `terminal:${id}`,
    subject: {
      kind: 'terminal',
      paneKey: id,
      ptyId: `pty-${id}`,
      ...(model ? { model } : {}),
      resumes: true
    },
    home: antigravityHostAccountHome(root),
    launchedAccountId: accountId,
    cut: {
      chain: 0,
      turnItemId: String(NOW - 1),
      turnEndedAt: NOW - 1,
      ...(resetsAt !== null ? { resetsAt } : {})
    }
  }
}

it('switches once for concurrent chat and terminal cuts and preserves every quota group reset', async () => {
  const onSwitched = vi.fn<() => void>()
  const h = await createAgyHarness({ onSwitched })
  const chatCutOnA = await h.makeCut('chat-d2-a', 'a', 'gemini-4-neon-high')
  const paneCutOnA = makeTerminalCut('tab-1:leaf-1', 'a', 'claude-opus-5-5-high', RESET + 60_000)
  let cooldownsAtSwitch: ReturnType<typeof h.settings>['accountCooldowns']
  let lateCut: ReturnType<typeof h.runSwitch> | undefined
  onSwitched.mockImplementationOnce(() => {
    cooldownsAtSwitch = h.settings().accountCooldowns
    lateCut = h.runSwitch([
      makeTerminalCut('tab-1:leaf-3', 'a', 'claude-opus-5-5-high', RESET + 120_000)
    ])
  })
  const [chatOutcome, paneOutcome] = await Promise.all([
    h.runSwitch([chatCutOnA]),
    h.runSwitch([paneCutOnA])
  ])
  await expect(lateCut).resolves.toBeUndefined()
  expect(onSwitched).toHaveBeenCalledTimes(1)
  const movedOutcomes = [chatOutcome, paneOutcome].filter(
    (entry) => entry && 'movedTo' in entry && entry.movedTo !== undefined
  )
  expect(movedOutcomes).toHaveLength(1)
  expect(
    movedOutcomes[0] && 'movedTo' in movedOutcomes[0] ? movedOutcomes[0].movedTo : undefined
  ).toBe('b@example.invalid')
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
  expect(cooldownsAtSwitch?.antigravity).toEqual({ 'a:gemini': RESET, 'a:3p': RESET + 60_000 })
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'a:gemini': RESET,
    'a:3p': RESET + 120_000
  })

  h.setPaused(['c'])
  const thirdPartyCutOnB = makeTerminalCut('tab-1:leaf-4', 'b', 'claude-opus-5-5-high')
  expect(await h.runSwitch([thirdPartyCutOnB])).toEqual({
    reasons: [{ cut: thirdPartyCutOnB, reason: 'all-cooling-down' }]
  })
  h.setPaused([])

  // A standalone terminal cut on b with unknown model cools b:all and switches b -> c (no chat transcript required).
  const paneCutOnB = makeTerminalCut('tab-1:leaf-2', 'b', undefined, RESET)
  const second = await h.runSwitch([paneCutOnB])
  expect(second && !('reasons' in second) ? second.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'a:gemini': RESET,
    'a:3p': RESET + 120_000,
    'b:all': RESET
  })
})

it('rechecks a waiting terminal cut after an expired chat selection rolls back', async () => {
  let now = NOW
  const onFlushState = vi.fn<() => void>()
  const h = await createAgyHarness({ now: () => now, onFlushState })
  const chatCut = await h.makeCut('chat-expiring', 'a', 'gemini-4-neon-high')
  const paneCut = makeTerminalCut(
    'tab-rollback:leaf-1',
    'a',
    'claude-opus-5-5-high',
    RESET + 60_000
  )
  let waiting: ReturnType<typeof h.runSwitch> | undefined
  onFlushState.mockImplementationOnce(() => {
    waiting = h.runSwitch([paneCut])
    now = RESET
  })

  await expect(h.runSwitch([chatCut])).resolves.toBeUndefined()
  await expect(waiting).resolves.toMatchObject({ id: paneCut.id, movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'a:3p': RESET + 60_000 })
})

it.skipIf(process.platform === 'win32')(
  'verifies unread backups before switching, skipping spent and unchecked candidates without re-probing',
  async () => {
    vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
      homePath: root,
      env: { SSH_CONNECTION: '192.0.2.10 54000 192.0.2.20 22' },
      platform: 'linux',
      run: vi.fn(),
      verifyVersion: vi.fn(async () => ({ supported: true as const, version: '1.5.26' }))
    })
    const geminiLimits = (remainingFraction: number) =>
      projectAntigravityUsageLimits(
        parseAntigravityUsageEnvelope({
          status: 'SUCCESS',
          command: {
            name: 'usage',
            data: {
              groups: [
                {
                  name: 'Gemini Models',
                  buckets: [
                    {
                      id: 'gemini-weekly',
                      name: 'Weekly Limit Remaining',
                      window: 'weekly',
                      remaining_fraction: remainingFraction,
                      reset_time: new Date(RESET).toISOString()
                    }
                  ]
                }
              ]
            }
          }
        })!,
        NOW
      )
    const spentGemini = geminiLimits(0)
    const availableGemini = geminiLimits(0.8)
    const probed: string[] = []
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
      probed.push(account.id)
      if (account.id === 'b') {
        return { kind: 'ok', limits: spentGemini, refreshedCredentials: null }
      }
      if (account.id === 'c') {
        return { kind: 'error', refreshedCredentials: null }
      }
      return { kind: 'ok', limits: availableGemini, refreshedCredentials: null }
    })

    const h = await createAgyHarness({
      accounts: [
        storedAccount('a', SOURCE),
        storedAccount('b', DESTINATION),
        storedAccount('c', THIRD),
        storedAccount('d', FOURTH)
      ],
      withRateLimits: true
    })
    const cutOnA = await h.makeCut('chat-verify-a', 'a', 'gemini-4-neon-high')
    const moved = await h.runSwitch([cutOnA])
    expect(probed).toEqual(['b', 'c', 'd'])
    expect(moved).toMatchObject({ movedTo: 'd@example.invalid' })
    expect(h.vault().selectedAccountId).toBe('d')
    expect(await h.tokenContents()).toBe(FOURTH)
    expect(probed).toEqual(['b', 'c', 'd'])

    // When the only remaining unread backup cannot be checked, stay put and do not re-probe c.
    await h.settleRateLimits()
    const cutOnD = await h.makeCut('chat-verify-d', 'd', 'gemini-4-neon-high')
    expect(await h.runSwitch([cutOnD])).toEqual({
      reasons: [{ cut: cutOnD, reason: 'all-cooling-down' }]
    })
    expect(h.vault().selectedAccountId).toBe('d')
    expect(probed).toEqual(['b', 'c', 'd'])

    // With only unchecked c as a backup, report could-not-check, record handled cut, and do not re-probe c.
    const h2 = await createAgyHarness({
      accounts: [storedAccount('a', SOURCE), storedAccount('c', THIRD)],
      withRateLimits: true
    })
    const cutOnlyUnchecked = await h2.makeCut('chat-only-c', 'a', 'gemini-4-neon-high')
    expect(await h2.runSwitch([cutOnlyUnchecked])).toEqual({
      reasons: [{ cut: cutOnlyUnchecked, reason: 'could-not-check' }]
    })
    expect(h2.vault().selectedAccountId).toBe('a')
    expect(h2.settings().automaticAccountSwitchHandledCuts?.antigravity).toEqual([
      `chat-only-c:${JSON.stringify(['chat-only-c', RESET])}`
    ])
    expect(probed).toEqual(['b', 'c', 'd', 'c'])
    const repeatCut = await h2.makeCut('chat-only-c-2', 'a', 'gemini-4-neon-high')
    expect(await h2.runSwitch([repeatCut])).toEqual({
      reasons: [{ cut: repeatCut, reason: 'could-not-check' }]
    })
    expect(probed).toEqual(['b', 'c', 'd', 'c'])

    // A sign-in-hold backup is skipped as not-signed-in and persisted as signedOutAt in the vault.
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValueOnce({
      kind: 'sign-in-hold',
      refreshedCredentials: null
    })
    const h3 = await createAgyHarness({
      accounts: [storedAccount('a', SOURCE), { ...storedAccount('c', THIRD), updatedAt: 0 }],
      withRateLimits: true
    })
    const cutRejected = await h3.makeCut('chat-rejected-c', 'a', 'gemini-4-neon-high')
    expect(await h3.runSwitch([cutRejected])).toEqual({
      reasons: [{ cut: cutRejected, reason: 'not-signed-in' }]
    })
    expect(h3.vault().selectedAccountId).toBe('a')
    expect(h3.vault().accounts.find((a) => a.id === 'c')?.signedOutAt).toBeTypeOf('number')
  }
)

it('hops onward on modelUnavailable (A->B->C) without signing B out, skips B if C also refuses, and returns to A after reset in the 2-account case', async () => {
  // 3-account case: A hits limit -> B refuses model -> C takes over -> if C also refuses, waits for A without bouncing to B.
  let now = NOW
  const h3 = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    now: () => now
  })
  const cutA = await h3.makeCut('chat-model-3', 'a', 'claude-opus-5-5-high', RESET)
  expect(await h3.runSwitch([cutA])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h3.vault().selectedAccountId).toBe('b')

  // B refuses the model: switch B -> C, keep B signed in, record :out:b.
  now = NOW + 1_000
  const onwardB: HostAutomaticAccountSwitchRequest['cuts'][number] = {
    ...cutA,
    launchedAccountId: 'b',
    onward: { accountId: 'b', signedOutAt: NOW + 500, reason: 'modelUnavailable', hops: 1 }
  }
  expect(await h3.runSwitch([onwardB])).toMatchObject({
    movedFrom: 'b@example.invalid',
    movedTo: 'c@example.invalid',
    onwardReason: 'modelUnavailable',
    hop: 1
  })
  expect(h3.vault().selectedAccountId).toBe('c')
  expect(h3.vault().accounts.find((a) => a.id === 'b')?.signedOutAt).toBeUndefined()

  // C also refuses the model while A is still cooling down: skips B (:out:b), reports all-cooling-down, writes NO :stop.
  now = NOW + 2_000
  const onwardC: HostAutomaticAccountSwitchRequest['cuts'][number] = {
    ...cutA,
    launchedAccountId: 'c',
    onward: { accountId: 'c', signedOutAt: NOW + 1_500, reason: 'modelUnavailable', hops: 2 }
  }
  expect(await h3.runSwitch([onwardC])).toMatchObject({
    reasons: [
      {
        reason: 'all-cooling-down',
        onwardFrom: 'c@example.invalid',
        onwardReason: 'modelUnavailable',
        hop: 2
      }
    ]
  })
  expect(h3.vault().selectedAccountId).toBe('c')
  expect(h3.vault().accounts.find((a) => a.id === 'c')?.signedOutAt).toBeUndefined()
  expect(
    h3.settings().automaticAccountSwitchHandledCuts?.antigravity?.some((e) => e.endsWith(':stop'))
  ).toBe(false)

  // Once A's cooldown expires, switches C -> A.
  now = RESET + 1_000
  expect(await h3.runSwitch([onwardC])).toMatchObject({
    movedFrom: 'c@example.invalid',
    movedTo: 'a@example.invalid',
    onwardReason: 'modelUnavailable',
    hop: 2
  })
  expect(h3.vault().selectedAccountId).toBe('a')

  // 2-account case: A hits limit -> B refuses model -> waits without :stop -> returns to A when A resets.
  now = NOW
  const h2 = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    now: () => now
  })
  const cut2 = await h2.makeCut('chat-model-2', 'a', 'claude-opus-5-5-high', RESET)
  expect(await h2.runSwitch([cut2])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h2.vault().selectedAccountId).toBe('b')

  now = NOW + 1_000
  const onward2B: HostAutomaticAccountSwitchRequest['cuts'][number] = {
    ...cut2,
    launchedAccountId: 'b',
    onward: { accountId: 'b', signedOutAt: NOW + 500, reason: 'modelUnavailable', hops: 1 }
  }
  expect(await h2.runSwitch([onward2B])).toMatchObject({
    reasons: [
      {
        reason: 'all-cooling-down',
        onwardFrom: 'b@example.invalid',
        onwardReason: 'modelUnavailable',
        hop: 1
      }
    ]
  })
  expect(h2.vault().selectedAccountId).toBe('b')
  expect(h2.vault().accounts.find((a) => a.id === 'b')?.signedOutAt).toBeUndefined()

  now = RESET + 1_000
  expect(await h2.runSwitch([onward2B])).toMatchObject({
    movedFrom: 'b@example.invalid',
    movedTo: 'a@example.invalid',
    onwardReason: 'modelUnavailable',
    hop: 1
  })
  expect(h2.vault().selectedAccountId).toBe('a')

  // If A also refuses after returning, pool is exhausted: write :stop and report no-other-account cleanly.
  now = RESET + 2_000
  const onward2A: HostAutomaticAccountSwitchRequest['cuts'][number] = {
    ...cut2,
    launchedAccountId: 'a',
    onward: { accountId: 'a', signedOutAt: RESET + 1_500, reason: 'modelUnavailable', hops: 2 }
  }
  expect(await h2.runSwitch([onward2A])).toMatchObject({
    reasons: [
      {
        reason: 'no-other-account',
        onwardFrom: 'a@example.invalid',
        onwardReason: 'modelUnavailable',
        hop: 2
      }
    ]
  })
  expect(
    h2.settings().automaticAccountSwitchHandledCuts?.antigravity?.some((e) => e.endsWith(':stop'))
  ).toBe(true)
  expect(await h2.runSwitch([onward2A])).toBeUndefined()
})
