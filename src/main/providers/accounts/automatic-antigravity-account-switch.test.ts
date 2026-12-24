import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  DEFAULT_ACCOUNT_COOLDOWN_MS,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { credential } from '../../antigravity/native-account-test-fixtures'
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
import { automaticSwitchCutIdentity } from './automatic-account-switch'
import type { HostAutomaticAccountSwitchRequest } from './automatic-antigravity-account-switch'
import { createAgyCandidatePicker } from './automatic-antigravity-quota-cuts'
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

it('switches on any model without usage evidence and scopes cooldowns per Antigravity quota group (gemini vs 3p vs all)', async () => {
  // Two accounts [a, b]: Gemini cut on a -> switches to b and cools a:gemini.
  // Then a 3p cut on b selects a (a:3p is NOT cooling), while a Gemini cut on b does NOT select a.
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  const geminiCutOnA = await h.makeCut('chat-gemini-a', 'a', 'gemini-4-neon-high')
  const first = await h.runSwitch([geminiCutOnA])
  expect(first && 'movedTo' in first ? first.movedTo : undefined).toBe('b@example.invalid')
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })

  // A Gemini cut on b cannot bounce back to a while a:gemini is cooling down.
  const geminiCutOnB = await h.makeCut('chat-gemini-b', 'b', 'gemini-pro-orchestrator-argon')
  expect(await h.runSwitch([geminiCutOnB])).toMatchObject({
    reasons: [{ cut: geminiCutOnB, reason: 'all-cooling-down' }]
  })
  expect(h.vault().selectedAccountId).toBe('b')

  // A 3p (Claude) cut on b CAN select a because only a:gemini is cooling down.
  const claudeCutOnB = await h.makeCut('chat-claude-b', 'b', 'claude-opus-5-5-high')
  const second = await h.runSwitch([claudeCutOnB])
  expect(second && 'movedTo' in second ? second.movedTo : undefined).toBe('a@example.invalid')
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'v1:m:a:a.gemini': RESET,
    'v1:m:b:a.gemini': RESET,
    'v1:m:b:a.3p': RESET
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
  expect(moved && 'movedTo' in moved ? moved.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'v1:m:a:a.all': NOW - 1 + DEFAULT_ACCOUNT_COOLDOWN_MS,
    'v1:m:a:a.3p': RESET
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
  expect(await h.runSwitch([expiredCut])).toEqual({ stopped: 'person_or_newer_work' })
  expect(reads).toBe(0)

  const cuts = await Promise.all(
    Array.from({ length: 100 }, (_, i) => h.makeCut(`chat-${i}`, 'a', 'gemini-4-neon-high'))
  )
  const res = await h.runSwitch(cuts)
  expect(res && 'reasons' in res ? res.reasons : []).toHaveLength(100)
  expect(res && 'reasons' in res ? res.reasons[0].reason : undefined).toBe('no-other-account')
  expect(reads).toBe(1)
})

it('gives guarded selection its own deadline after a slow snapshot', async () => {
  let now = NOW
  const h = await createAgyHarness({
    now: () => now,
    onVaultRead: () => {
      now = NOW + 14_500
    },
    onFlushState: () => {
      now = NOW + 15_500
    }
  })
  const cut = await h.makeCut('slow-snapshot', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).resolves.toMatchObject({ movedTo: 'b@example.invalid' })
})

it('reports a failed rollback flush after a pre-publish conflict', async () => {
  const h = await createAgyHarness({
    conflictAfterBeforeWrite: true,
    onFlushState: () => {
      if (!h.settings().automaticAccountSwitchHandledCuts) {
        throw new Error('rollback write failed')
      }
    }
  })
  const cut = await h.makeCut('rollback-flush', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow('rollback write failed')
  expect(h.vault().selectedAccountId).toBe('a')
})

it('keeps pendingAutomaticSelection and cooldowns when a post-write readback times out', async () => {
  const onSwitched = vi.fn()
  const h = await createAgyHarness({ keychainReadbackTimeout: true, onSwitched })
  const cut = await h.makeCut('chat-readback-timeout', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow("The keychain didn't answer.")
  expect(onSwitched).toHaveBeenCalledTimes(1)
  expect(h.vault().pendingAutomaticSelection).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
})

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
  expect(moved && 'movedTo' in moved ? moved.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
})

it('rolls back persisted cooldown and handled cut when credential write fails', async () => {
  const h = await createAgyHarness({ failWrite: true })
  const cut = await h.makeCut('chat-fail', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow('credential write failed')
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  // Source-only cooldown evidence is preserved even when selection rolls back; handled cuts roll back.
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

it('skips paused Antigravity backups, switches away from a paused active account, stops when all backups are paused, and restores on resume', async () => {
  const h = await createAgyHarness()
  // Pausing b skips it and picks c, even when active a is also paused.
  h.setPaused(['a', 'b'])
  const cutA = await h.makeCut('chat-paused-a', 'a', 'gemini-4-neon-high')
  const moved = await h.runSwitch([cutA])
  expect(moved && 'movedTo' in moved ? moved.movedTo : undefined).toBe('c@example.invalid')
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
  expect(resumed && 'movedTo' in resumed ? resumed.movedTo : undefined).toBe('b@example.invalid')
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
  // Host selection is no longer vetoed by one chat's missing transcript; each chat checks its own continuation.
  expect(await noHistory.runSwitch([cutNoHistory])).toMatchObject({
    id: 'chat-no-history',
    movedTo: 'b@example.invalid'
  })

  const denial = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  const denied = { ...cutNoHistory, cut: { ...cutNoHistory.cut, switchOnly: true as const } }
  const next = await denial.makeCut('other-chat', 'a', 'gemini-4-neon-high')
  expect(await denial.runSwitch([denied, next])).toMatchObject({
    handled: [next],
    skippedReasons: [{ cut: denied, reason: 'history-cannot-move' }]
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

it.each([
  {
    rootCause: 'quota',
    cause: 'prediction-denied' as const,
    selectedAccountId: 'b',
    outcome: {
      reasons: [{ reason: 'history-cannot-move', onwardCause: 'prediction-denied' }]
    }
  },
  {
    rootCause: 'prediction-denied',
    cause: 'quota' as const,
    selectedAccountId: 'c',
    outcome: { movedTo: 'c@example.invalid', onwardCause: 'quota' }
  }
])(
  'uses the current failure to check history after $rootCause → $cause',
  async ({ rootCause, cause, selectedAccountId, outcome }) => {
    const h = await createAgyHarness({
      accounts: [
        storedAccount('a', SOURCE),
        storedAccount('b', DESTINATION),
        storedAccount('c', THIRD)
      ]
    })
    const rootCut = await h.makeCut('mixed-history', 'a', 'gemini-4-neon-high')
    const cut = {
      ...rootCut.cut,
      ...(rootCause === 'prediction-denied' && { switchOnly: true as const })
    }
    expect(await h.runSwitch([{ ...rootCut, cut }])).toMatchObject({ movedTo: 'b@example.invalid' })
    await rm(join(root, '.gemini', 'antigravity-cli', 'brain', rootCut.id), {
      recursive: true,
      force: true
    })
    expect(
      await h.runSwitch(
        [
          {
            ...rootCut,
            cut,
            launchedAccountId: 'b',
            onward: { accountId: 'b', signedOutAt: NOW + 1_000, cause, resetsAt: RESET }
          }
        ],
        NOW + 1_000
      )
    ).toMatchObject(outcome)
    expect(h.vault().selectedAccountId).toBe(selectedAccountId)
  }
)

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
  let queuedAtPublish = false
  let lateCut: ReturnType<typeof h.runSwitch> | undefined
  onSwitched.mockImplementationOnce(() => {
    cooldownsAtSwitch = h.settings().accountCooldowns
    queuedAtPublish = readHandledSwitchRoot(
      readAutomaticAccountSwitchHandledCuts(h.settings(), 'antigravity'),
      automaticSwitchCutIdentity(paneCutOnA.id, paneCutOnA.cut)
    ).visited.has('a')
    lateCut = h.runSwitch([
      makeTerminalCut('tab-1:leaf-3', 'a', 'claude-opus-5-5-high', RESET + 120_000)
    ])
  })
  const [chatOutcome, paneOutcome] = await Promise.all([
    h.runSwitch([chatCutOnA]),
    h.runSwitch([paneCutOnA])
  ])
  await expect(lateCut).resolves.toEqual({ stopped: 'person_or_newer_work' })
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
  expect(queuedAtPublish).toBe(true)
  expect(cooldownsAtSwitch?.antigravity).toEqual({
    'v1:m:a:a.gemini': RESET,
    'v1:m:a:a.3p': RESET + 60_000
  })
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'v1:m:a:a.gemini': RESET,
    'v1:m:a:a.3p': RESET + 120_000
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
  expect(second && 'movedTo' in second ? second.movedTo : undefined).toBe('c@example.invalid')
  expect(h.vault().selectedAccountId).toBe('c')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({
    'v1:m:a:a.gemini': RESET,
    'v1:m:a:a.3p': RESET + 120_000,
    'v1:m:b:a.3p': RESET,
    'v1:m:b:a.all': RESET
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

  await expect(h.runSwitch([chatCut])).resolves.toEqual({ stopped: 'person_or_newer_work' })
  await expect(waiting).resolves.toMatchObject({ id: paneCut.id, movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.3p': RESET + 60_000 })
})

it.skipIf(process.platform === 'win32')(
  'verifies unread backups before switching, skipping spent and unchecked candidates without re-probing',
  async () => {
    vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
      homePath: root,
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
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
    const probed: string[] = []
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
      probed.push(account.id)
      return { kind: 'ok', limits: spentGemini, refreshedCredentials: null }
    })

    const h = await createAgyHarness({
      accounts: [
        storedAccount('a', SOURCE),
        {
          ...storedAccount('b', DESTINATION),
          usage: [
            {
              target: { runtime: 'host', wslDistro: null },
              rateLimits: spentGemini,
              source: 'active'
            }
          ]
        },
        storedAccount('c', THIRD),
        storedAccount('d', FOURTH)
      ],
      withRateLimits: true
    })
    const cutOnA = await h.makeCut('chat-verify-a', 'a', 'gemini-4-neon-high')
    const moved = await h.runSwitch([cutOnA])
    // Skips known-spent b from stored reading, selects unread c in order without probing any account.
    expect(probed).toEqual([])
    expect(moved).toMatchObject({ movedTo: 'c@example.invalid' })
    expect(h.vault().selectedAccountId).toBe('c')
    expect(await h.tokenContents()).toBe(THIRD)
    expect(probed).toEqual([])
  }
)

it('walks GCP prediction denials and quota failures across saved order past 3 hops without excluding GCP, signing out, or cooling denied accounts', async () => {
  const gcpCred = (id: string) =>
    JSON.stringify({
      auth_method: 'gcp',
      unified: true,
      token: {
        access_token: `gcp-tok-${id}`,
        refresh_token: `gcp-ref-${id}`
      }
    })
  const gcpAccount = (id: string) => ({
    ...storedAccount(id, gcpCred(id)),
    authMethod: 'gcp'
  })
  // 1-account switchOnly denial stops immediately and never replays on repeat sweep.
  let flushes = 0
  const solo = await createAgyHarness({
    accounts: [gcpAccount('a')],
    onFlushState: () => {
      flushes++
    }
  })
  const soloCut = await solo.makeCut('chat-solo', 'a', 'gemini-4-neon-high', null)
  const soloSwitchCut = { ...soloCut, cut: { ...soloCut.cut, switchOnly: true as const } }
  expect(await solo.runSwitch([soloSwitchCut])).toMatchObject({
    reasons: [{ reason: 'no-other-account' }]
  })
  expect(await solo.runSwitch([soloSwitchCut])).toEqual({ stopped: 'person_or_newer_work' })
  const burst = Array.from({ length: 100 }, (_, index) => ({
    ...soloSwitchCut,
    id: `burst-${index}`
  }))
  const before = flushes
  await solo.runSwitch(burst)
  expect(flushes - before).toBe(1)
  expect(await solo.runSwitch(burst)).toEqual({ stopped: 'person_or_newer_work' })
  expect(flushes - before).toBe(1)

  // 8-account roster (mixed GCP + OAuth): denial -> quota -> denial -> ... -> exhaustion after 7 moves (N-1).
  let now = NOW
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const accounts = ids.map((id, i) =>
    i % 2 === 0 ? gcpAccount(id) : storedAccount(id, credential(id, i + 1))
  )
  const h = await createAgyHarness({ accounts, now: () => now })
  const baseCut = await h.makeCut('chat-8', 'a', 'gemini-4-neon-high', null)
  const rootCut = { ...baseCut, cut: { ...baseCut.cut, switchOnly: true as const } }
  const rootCutId = automaticSwitchCutIdentity(rootCut.id, rootCut.cut)

  const firstMove = await h.runSwitch([rootCut])
  expect(firstMove && 'movedTo' in firstMove ? firstMove.movedTo : undefined).toBe(
    'b@example.invalid'
  )
  expect(h.vault().selectedAccountId).toBe('b')
  // Prediction denial on a records NO cooldown on a and leaves a signed in.
  expect(h.settings().accountCooldowns?.antigravity ?? {}).toEqual({})
  expect(h.vault().accounts.find((x) => x.id === 'a')?.signedOutAt).toBeUndefined()

  const visitedOrder = ['b']
  for (let i = 1; i < ids.length - 1; i++) {
    const failed = ids[i]
    const cause = i === 1 ? ('quota' as const) : ('prediction-denied' as const)
    now += 1_000
    const moved = await h.runSwitch([
      {
        ...rootCut,
        launchedAccountId: failed,
        onward: {
          accountId: failed,
          signedOutAt: now,
          cause,
          ...(cause === 'quota' ? { resetsAt: now + 30_000 } : {})
        }
      }
    ])
    expect(moved).toMatchObject({ movedTo: `${ids[i + 1]}@example.invalid` })
    visitedOrder.push(ids[i + 1])
  }
  expect(visitedOrder).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h'])
  // Only b (quota) got a cooldown; denied GCP/OAuth accounts never got cooldowns or signedOutAt.
  expect(Object.keys(h.settings().accountCooldowns?.antigravity ?? {})).toEqual(['v1:m:b:a.gemini'])
  expect(h.vault().accounts.every((x) => x.signedOutAt === undefined)).toBe(true)

  // Even after b's cooldown expires, failing on h exhausts the 8-account roster (no wrap back to a..g) and never replays.
  now += 60_000
  const lastOnward = {
    ...rootCut,
    launchedAccountId: 'h',
    onward: { accountId: 'h', signedOutAt: now, cause: 'prediction-denied' as const }
  }
  expect(await h.runSwitch([lastOnward])).toMatchObject({
    reasons: [{ reason: 'no-other-account' }]
  })
  expect(
    readHandledSwitchRoot(
      readAutomaticAccountSwitchHandledCuts(h.settings(), 'antigravity'),
      rootCutId
    ).stopped
  ).toBe(true)
  expect(await h.runSwitch([lastOnward])).toEqual({ stopped: 'person_or_newer_work' })

  // Coalesced switchOnly cuts each retain their source in handled walk entries with no cooldowns;
  // candidate picker bypasses group-only memoization for differing visited histories.
  const h2 = await createAgyHarness({
    accounts: [
      gcpAccount('a'),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD),
      storedAccount('d', FOURTH)
    ]
  })
  const c1 = {
    ...(await h2.makeCut('chat-c1', 'a', 'gemini-4-neon-high', null)),
    cut: {
      ...(await h2.makeCut('chat-c1', 'a', 'gemini-4-neon-high', null)).cut,
      switchOnly: true as const
    }
  }
  const c2 = {
    ...(await h2.makeCut('chat-c2', 'a', 'gemini-4-neon-high', null)),
    cut: {
      ...(await h2.makeCut('chat-c2', 'a', 'gemini-4-neon-high', null)).cut,
      switchOnly: true as const
    }
  }
  const thirdGroup = makeTerminalCut('different-group', 'a', 'claude-opus-5-5-high', null)
  const c3 = { ...thirdGroup, cut: { ...thirdGroup.cut, switchOnly: true as const } }
  const coalesced = await h2.runSwitch([c1, c2, c3])
  expect(coalesced && 'handled' in coalesced ? coalesced.handled?.map((x) => x.id) : []).toEqual([
    'chat-c1',
    'chat-c2'
  ])
  expect(h2.settings().accountCooldowns?.antigravity ?? {}).toEqual({})
  const handledSet = readAutomaticAccountSwitchHandledCuts(h2.settings(), 'antigravity')
  expect(
    readHandledSwitchRoot(handledSet, automaticSwitchCutIdentity(c1.id, c1.cut)).visited.has('a')
  ).toBe(true)
  expect(
    readHandledSwitchRoot(handledSet, automaticSwitchCutIdentity(c2.id, c2.cut)).visited.has('a')
  ).toBe(true)
  // Both coalesced cuts failing onward on b (c1 denial, c2 quota) coalesce b->c, record b for both, and cool b:gemini.
  const onwardB1 = {
    ...c1,
    launchedAccountId: 'b',
    onward: { accountId: 'b', signedOutAt: NOW + 1_000, cause: 'prediction-denied' as const }
  }
  const onwardB2 = {
    ...c2,
    launchedAccountId: 'b',
    onward: {
      accountId: 'b',
      signedOutAt: NOW + 1_000,
      cause: 'quota' as const,
      resetsAt: NOW + 90_000
    }
  }
  const fresh = await h2.makeCut('fresh', 'b', 'gemini-4-neon-high', NOW + 90_000)
  const onwardMoved = await h2.runSwitch(
    [onwardB1, onwardB2, fresh, { ...c3, onward: onwardB1.onward }],
    NOW + 1_000
  )
  expect(
    onwardMoved && 'handled' in onwardMoved ? onwardMoved.handled?.map((x) => x.id) : []
  ).toEqual(['chat-c1', 'chat-c2', 'fresh'])
  expect(h2.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:b:a.gemini': NOW + 90_000 })
  const afterB = readAutomaticAccountSwitchHandledCuts(h2.settings(), 'antigravity')
  expect(
    readHandledSwitchRoot(afterB, automaticSwitchCutIdentity(c2.id, c2.cut)).visited.has('b')
  ).toBe(true)

  expect([
    ...readHandledSwitchRoot(afterB, automaticSwitchCutIdentity(c3.id, c3.cut)).visited
  ]).toEqual(['a', 'b'])
  const next = { accountId: 'c', signedOutAt: NOW + 2_000, cause: 'prediction-denied' as const }
  const movedAgain = await h2.runSwitch(
    [c1, fresh].map((cut) => ({ ...cut, launchedAccountId: 'c', onward: next })),
    NOW + 2_000
  )
  expect(movedAgain && 'handledHops' in movedAgain && movedAgain.handledHops).toEqual(
    new Map([
      [automaticSwitchCutIdentity(c1.id, c1.cut), 3],
      [automaticSwitchCutIdentity(fresh.id, fresh.cut), 2]
    ])
  )
  const pick = createAgyCandidatePicker(
    [{ account: storedAccount('b', DESTINATION) }, { account: storedAccount('c', THIRD) }],
    undefined,
    { runtime: 'host', wslDistro: null },
    NOW,
    60_000,
    () => true
  )
  expect(pick('gemini', new Set(['a']))).toMatchObject({ candidate: { accountId: 'b' } })
  expect(pick('gemini', new Set(['a', 'b']))).toMatchObject({ candidate: { accountId: 'c' } })
})

it('names Antigravity external_login, source_unknown, could-not-check, and switch_failed exits', async () => {
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  const base = await h.makeCut('chat-ext', 'a', 'gemini-4-neon-high')
  for (const auth of ['auth:oauth-personal', 'auth:gemini-api-key', 'auth:agent-platform']) {
    expect(await h.runSwitch([{ ...base, record: undefined, launchedAccountId: auth }])).toEqual({
      stopped: 'external_login'
    })
  }
  expect(
    await h.runSwitch([
      { ...base, record: undefined, launchedAccountId: undefined, sourceProof: { kind: 'unknown' } }
    ])
  ).toEqual({ stopped: 'source_unknown' })
  const hBadCred = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', 'not-json')]
  })
  const badCut = await hBadCred.makeCut('chat-bad', 'a', 'gemini-4-neon-high')
  expect(await hBadCred.runSwitch([badCut])).toMatchObject({
    reasons: [{ reason: 'not-signed-in' }]
  })
})
