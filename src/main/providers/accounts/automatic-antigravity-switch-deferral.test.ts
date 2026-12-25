import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  AntigravityAutomaticSelectionBlocked,
  AntigravitySelectionSuperseded,
  isDefinitePrePublishFailure
} from '../../antigravity/native-account-selection-commit'
import { AntigravityKeychainAccessError } from '../../antigravity/native-macos-credentials'
import { fetchInactiveAntigravityAccountUsage } from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import { prepareHostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import {
  parseAntigravityUsageEnvelope,
  projectAntigravityUsageLimits
} from '../../rate-limits/providers/antigravity/antigravity-usage-response'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  DESTINATION,
  SOURCE,
  createAgyHarness,
  stopAgyHarnessRateLimits,
  storedAccount
} from './automatic-antigravity-account-switch.test-fixture'
import { agyCutId } from './automatic-antigravity-quota-cuts'
import { agySwitchDeferral, withAgyDeferral } from './automatic-antigravity-switch-deferral'
import type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'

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

let root: string

beforeEach(async () => {
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  root = await mkdtemp(join(tmpdir(), 'orca-agy-deferral-'))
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
  vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

const entry = (id: string, extra: Partial<AutomaticAccountSwitchCut> = {}) => {
  const trigger: AutomaticAccountSwitchCut = {
    id,
    home: { variable: 'HOME', path: '/homes/agy' },
    cut: { chain: 0, turnItemId: id, turnEndedAt: NOW - 1 },
    ...extra
  }
  return { cutId: id, trigger }
}

/** Holds other account work open in the service until released. */
function holdAccountWork() {
  const gate = Promise.withResolvers<void>()
  let reads = 0
  let holding = false
  return {
    onVaultRead: async () => {
      reads += 1
      if (holding) {
        await gate.promise
      }
    },
    reads: () => reads,
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      gate.resolve()
    }
  }
}

it('ends every wait: backoff floor, deferral and mid-run caps, deadline, and cut age', () => {
  const service = {}
  const deferral = agySwitchDeferral(service, () => true)
  const cut = entry('cut-1')
  expect(deferral.defer([cut], NOW, false)).toEqual({ reasons: [], deferred: [cut.trigger] })
  // Held until its retry time, without a second deferral.
  expect(deferral.split([cut], NOW + 9_999)).toEqual({ due: [], held: [cut], expired: [] })
  expect(deferral.split([cut], NOW + 10_000).due).toEqual([cut])
  for (const at of [10_000, 20_000, 30_000]) {
    expect(deferral.defer([cut], NOW + at, false).deferred).toEqual([cut.trigger])
  }
  // The fifth deferral ends with a reason, and a later sweep finalizes it with no attempt.
  expect(deferral.defer([cut], NOW + 40_000, false)).toEqual({
    reasons: [{ cut: cut.trigger, reason: 'could-not-check', timedOut: true }]
  })
  expect(deferral.split([cut], NOW + 50_000)).toEqual({
    due: [],
    held: [],
    expired: [{ cut: cut.trigger, reason: 'could-not-check', timedOut: true }]
  })

  const midRun = agySwitchDeferral({}, () => true)
  const first = entry('mid-1')
  const second = entry('mid-2')
  // Only the attempt's first cut reached its accounts; the rest never ran.
  expect(midRun.defer([first, second], NOW, true).deferred).toHaveLength(2)
  expect(midRun.cacheOnly(second)).toBe(false)
  expect(midRun.cacheOnly(first)).toBe(true)
  midRun.defer([first], NOW + 10_000, true)
  expect(midRun.defer([first], NOW + 20_000, true).reasons).toHaveLength(1)

  const late = agySwitchDeferral({}, () => true)
  const old = entry('old')
  late.defer([old], NOW, false)
  // Past the 45s deadline, an expired cut ends in the split with no read at all.
  expect(late.split([old], NOW + 45_001).expired).toHaveLength(1)
  const aged = agySwitchDeferral({}, () => true)
  const agedCut = entry('aged', {
    cut: { chain: 0, turnItemId: 'aged', turnEndedAt: NOW - 59_000 }
  })
  aged.defer([agedCut], NOW, false)
  expect(aged.split([agedCut], NOW + 1_001).expired).toHaveLength(1)
})

it('holds new cuts behind a busy wait, exempts terminal cuts, and drops cuts that moved on', () => {
  const deferral = agySwitchDeferral({}, (cut) => cut.id !== 'gone')
  deferral.defer([entry('busy')], NOW, false)
  const fresh = entry('fresh')
  const terminal = entry('pane', {
    subject: { kind: 'terminal', paneKey: 'pane', ptyId: 'pty-pane', resumes: true }
  })
  expect(deferral.split([fresh, terminal], NOW + 1_000)).toEqual({
    due: [terminal],
    held: [fresh],
    expired: []
  })
  // A held cut's wait starts when it was first held.
  expect(deferral.split([fresh], NOW + 46_001).expired).toHaveLength(1)
  expect(deferral.defer([entry('gone'), terminal], NOW, false)).toEqual({
    reasons: [],
    deferred: [terminal.trigger]
  })
  // An onward hop reports its own outcome, and a chat that moved on needs no note.
  expect(
    deferral.stopped([
      entry('gone'),
      entry('hop', { onward: { accountId: 'b', signedOutAt: NOW } })
    ])
  ).toEqual([])
  // 100 cuts stay bounded by their own caps.
  const many = Array.from({ length: 100 }, (_, i) => entry(`many-${i}`))
  const bounded = agySwitchDeferral({}, () => true)
  for (let i = 0; i < 4; i++) {
    expect(bounded.defer(many, NOW + i * 10_000, false).deferred).toHaveLength(100)
  }
  expect(bounded.defer(many, NOW + 40_000, false).reasons).toHaveLength(100)
})

it('keeps a moved result intact and adds only cuts it did not handle', () => {
  const [a, b] = [entry('a').trigger, entry('b').trigger]
  const moved = { ...a, movedTo: 'B', handled: [a] }
  const ended = [{ cut: b, reason: 'could-not-check' as const }]
  expect(withAgyDeferral(moved, ended, [])).toEqual({ ...moved, skippedReasons: ended })
  expect(withAgyDeferral(undefined, [], [])).toBeUndefined()
  expect(withAgyDeferral(undefined, [], [b])).toEqual({ reasons: [], deferred: [b] })
})

it('defers a cut while other account work runs, reading nothing, then switches on retry', async () => {
  let now = NOW
  let saves = 0
  const work = holdAccountWork()
  const h = await createAgyHarness(root, {
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    now: () => now,
    onVaultRead: work.onVaultRead,
    onSaveState: () => (saves += 1)
  })
  const cut = await h.makeCut('chat-busy', 'a', 'gemini-4-neon-high')
  work.hold()
  const busy = h.service.readCurrentAccount()
  await vi.waitFor(() => expect(work.reads()).toBe(1))

  expect(await h.runSwitch([cut])).toEqual({ reasons: [], deferred: [cut] })
  expect(work.reads()).toBe(1)
  now = NOW + 5_000
  work.release()
  await busy
  const reads = work.reads()
  // Its backoff still holds it, even with the service free.
  expect(await h.runSwitch([cut])).toEqual({ reasons: [], deferred: [cut] })
  expect({ reads: work.reads(), saves }).toEqual({ reads, saves: 0 })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()

  now = NOW + 10_000
  expect(await h.runSwitch([cut])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
})

it('ends a long wait with could-not-check and leaves the cut open for a later turn', async () => {
  let now = NOW
  const work = holdAccountWork()
  const h = await createAgyHarness(root, { now: () => now, onVaultRead: work.onVaultRead })
  const cut = await h.makeCut('chat-capped', 'a', 'gemini-4-neon-high')
  work.hold()
  const busy = h.service.readCurrentAccount()
  await vi.waitFor(() => expect(work.reads()).toBe(1))
  for (const at of [0, 10_000, 20_000, 30_000]) {
    now = NOW + at
    expect(await h.runSwitch([cut])).toEqual({ reasons: [], deferred: [cut] })
  }
  now = NOW + 40_000
  expect(await h.runSwitch([cut])).toEqual({
    reasons: [{ cut, reason: 'could-not-check', timedOut: true }]
  })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
  expect(work.reads()).toBe(1)
  work.release()
  await busy
})

it('reports could-not-check when the third busy commit ends a second hop', async () => {
  let busy = false
  let read: Promise<unknown> | undefined
  const h = await createAgyHarness(root, {
    onFlushState: () => {
      if (busy) {
        read ??= h.service.readCurrentAccount()
      }
    }
  })
  const cut = await h.makeCut('busy-hop', 'a', 'gemini-4-neon-high')
  expect(await h.runSwitch([cut])).toMatchObject({ movedTo: 'b@example.invalid' })
  const onward = {
    accountId: 'b',
    signedOutAt: NOW,
    cause: 'quota' as const,
    resetsAt: NOW + 60_000
  }
  const hop = { ...cut, launchedAccountId: 'b', onward }
  busy = true
  for (const at of [0, 10_000, 20_000]) {
    read = undefined
    const result = await h.runSwitch([hop], NOW + at)
    expect(read).toBeDefined()
    await read
    expect(result).toEqual(at < 20_000 ? { reasons: [], deferred: [hop] } : undefined)
  }
  expect(h.stops).toEqual(['could-not-check', 'could-not-check', 'could-not-check'])
})

it('rolls back and defers when account work starts mid-selection', async () => {
  let started: Promise<unknown> | undefined
  const h = await createAgyHarness(root, {
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    onFlushState: () => {
      started ??= h.service.readCurrentAccount()
    }
  })
  const cut = await h.makeCut('chat-mid-run', 'a', 'gemini-4-neon-high')
  expect(await h.runSwitch([cut])).toEqual({ reasons: [], deferred: [cut] })
  await started
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  expect(h.settings().accountCooldowns).toEqual({
    antigravity: { 'v1:m:a:a.gemini': NOW + 60_000 }
  })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'retries from settled account checks only: a hit switches, a miss reports could-not-check',
  async () => {
    vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
      homePath: root,
      env: {},
      platform: 'linux',
      run: vi.fn(),
      verifyVersion: vi.fn(async () => ({ supported: true as const, version: '1.5.26' }))
    })
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValue({
      kind: 'error',
      refreshedCredentials: null
    })
    const h = await createAgyHarness(root, {
      accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
      withRateLimits: true,
      now: () => NOW + 10_000
    })
    const cut = await h.makeCut('chat-cache-miss', 'a', 'gemini-4-neon-high')
    // This cut's own attempt was cut short after it read its accounts, so it reads none again.
    agySwitchDeferral(h.service, () => true).defer(
      [{ trigger: cut, cutId: agyCutId(cut) }],
      NOW,
      true
    )
    expect(await h.runSwitch([cut], NOW + 10_000)).toMatchObject({ movedTo: 'b@example.invalid' })
    expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
    expect(h.vault().selectedAccountId).toBe('b')
  }
)

it.skipIf(process.platform === 'win32')(
  'still reads accounts for another cut right after a different cut was cut short',
  async () => {
    vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
      homePath: root,
      env: {},
      platform: 'linux',
      run: vi.fn(),
      verifyVersion: vi.fn(async () => ({ supported: true as const, version: '1.5.26' }))
    })
    const roomy = parseAntigravityUsageEnvelope({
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
                  remaining_fraction: 0.8,
                  reset_time: new Date(NOW + 3_600_000).toISOString()
                }
              ]
            }
          ]
        }
      }
    })!
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValue({
      kind: 'ok',
      limits: projectAntigravityUsageLimits(roomy, NOW),
      refreshedCredentials: null
    })
    const h = await createAgyHarness(root, {
      accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
      withRateLimits: true,
      now: () => NOW + 5_000
    })
    const chat = await h.makeCut('chat-3p-cut-short', 'a', 'claude-opus-5-5-high')
    agySwitchDeferral(h.service, () => true).defer(
      [{ trigger: chat, cutId: agyCutId(chat) }],
      NOW,
      true
    )
    // A terminal pane asks once per turn end, so a cache-only miss would end its turn unmoved.
    const pane: AutomaticAccountSwitchCut = {
      id: 'terminal:tab-1:leaf-1',
      subject: { kind: 'terminal', paneKey: 'tab-1:leaf-1', ptyId: 'pty-1', resumes: true },
      home: antigravityHostAccountHome(root),
      launchedAccountId: 'a',
      cut: { chain: 0, turnItemId: String(NOW - 1), turnEndedAt: NOW - 1, resetsAt: NOW + 60_000 }
    }
    expect(await h.runSwitch([pane], NOW + 5_000)).toMatchObject({ movedTo: 'b@example.invalid' })
    expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
  }
)

it('stops for a person when the keychain is unavailable, and waits when its check is slow', async () => {
  const slow = await createAgyHarness(root, { automaticSelection: async () => 'timeout' })
  const slowCut = await slow.makeCut('chat-slow', 'a', 'gemini-4-neon-high')
  expect(await slow.runSwitch([slowCut])).toEqual({ reasons: [], deferred: [slowCut] })

  let reads = 0
  const locked = await createAgyHarness(root, {
    automaticSelection: async () => false,
    onVaultRead: () => {
      reads += 1
    }
  })
  const lockedCut = await locked.makeCut('chat-locked', 'a', 'gemini-4-neon-high')
  expect(await locked.runSwitch([lockedCut])).toEqual({
    reasons: [{ cut: lockedCut, reason: 'could-not-check' }]
  })
  expect(reads).toBe(0)
  expect(locked.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

it('reports a refused keychain read before publishing for every cut it left, then stops reading', async () => {
  expect(new AntigravityAutomaticSelectionBlocked()).toBeInstanceOf(AntigravitySelectionSuperseded)
  expect(isDefinitePrePublishFailure(new AntigravityAutomaticSelectionBlocked())).toBe(true)
  let refuse = false
  let reads = 0
  const h = await createAgyHarness(root, {
    readError: () =>
      refuse ? new AntigravityKeychainAccessError('antigravityKeychainDenied') : undefined,
    onVaultRead: () => {
      reads += 1
    }
  })
  const first = await h.makeCut('chat-keychain-1', 'a', 'gemini-4-neon-high')
  const second = await h.makeCut('chat-keychain-2', 'a', 'claude-opus-5-5-high')
  refuse = true
  expect(await h.runSwitch([first, second])).toEqual({
    reasons: [
      { cut: first, reason: 'could-not-check' },
      { cut: second, reason: 'could-not-check' }
    ]
  })
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.settings().accountCooldowns).toEqual({
    antigravity: { 'v1:m:a:a.gemini': NOW + 60_000, 'v1:m:a:a.3p': NOW + 60_000 }
  })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
  expect(h.stops).toEqual(['could-not-check'])
  // The failed brief read now blocks automatic selection before any account is read.
  const readsBefore = reads
  const third = await h.makeCut('chat-keychain-3', 'a', 'gemini-4-neon-high')
  expect(await h.runSwitch([third])).toEqual({
    reasons: [{ cut: third, reason: 'could-not-check' }]
  })
  expect(reads).toBe(readsBefore)
})
