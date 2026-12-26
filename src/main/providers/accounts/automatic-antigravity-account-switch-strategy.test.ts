import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { SettingsUpdate } from '../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  projectHostOwnedSettings,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot,
  resolveHostOwnedSetting,
  settingScope
} from '../../../shared/settings/host-owned-settings'
import {
  agyCooldownKey,
  agyQuotaGroupMatchesAutoSwitchStrategy,
  isAgyQuotaTrigger
} from '../../antigravity/accounts/agy-quota-group'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { agyCutId } from './automatic-antigravity-quota-cuts'
import { isSignedOutContinueBlockedOnHost } from './automatic-switch-onward'
import { createAgyHarness, RESET } from './automatic-antigravity-account-switch.test-fixture'

vi.mock('../../antigravity/login/agy-login-change-watch', async (orig) => ({
  ...(await orig()),
  followAgyLoginChanges: () => ({ ready: Promise.resolve(), release: () => {} })
}))

let root: string

beforeEach(async () => {
  // Match the fixture's file-backed login on hosts with a keyring.
  vi.stubEnv('SSH_CONNECTION', '192.0.2.10 54000 192.0.2.20 22')
  root = await mkdtemp(join(tmpdir(), 'orca-agy-strategy-'))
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
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('declares antigravityAutoSwitchStrategy as host-owned with either default and filters quota groups', () => {
  expect(settingScope('antigravityAutoSwitchStrategy')).toBe('host')
  expect(resolveHostOwnedSetting({}, 'antigravityAutoSwitchStrategy')).toBe('either')
  expect(
    resolveHostOwnedSetting(
      { antigravityAutoSwitchStrategy: 'gemini' },
      'antigravityAutoSwitchStrategy'
    )
  ).toBe('gemini')
  const projected = projectHostOwnedSettings({})
  expect(projected.antigravityAutoSwitchStrategy).toBe('either')
  expect(projected.hostSettingWrites).toContain('antigravityAutoSwitchStrategy')
  expect(SettingsUpdate.parse({ antigravityAutoSwitchStrategy: '3p' })).toEqual({
    antigravityAutoSwitchStrategy: '3p'
  })
  expect(() => SettingsUpdate.parse({ antigravityAutoSwitchStrategy: 'claude' })).toThrow()

  expect(agyQuotaGroupMatchesAutoSwitchStrategy('gemini', 'either')).toBe(true)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('3p', 'either')).toBe(true)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('all', 'either')).toBe(true)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('gemini', 'gemini')).toBe(true)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('3p', 'gemini')).toBe(false)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('all', 'gemini')).toBe(false)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('gemini', '3p')).toBe(false)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('3p', '3p')).toBe(true)
  expect(agyQuotaGroupMatchesAutoSwitchStrategy('all', '3p')).toBe(false)
  expect(isAgyQuotaTrigger({ cut: {} })).toBe(true)
  expect(isAgyQuotaTrigger({ cut: { switchOnly: true } })).toBe(false)
  expect(isAgyQuotaTrigger({ cut: {}, onward: { cause: 'quota' } })).toBe(true)
  expect(isAgyQuotaTrigger({ cut: {}, onward: { cause: 'signed-out' } })).toBe(false)
})

it('records verified source cooldowns for excluded-pool quota cuts without switching or emitting keychain failure notes', async () => {
  const h = await createAgyHarness(root, {
    automaticSelection: async () => false
  })
  const opusCut = await h.makeCut('chat-opus-cooldown', 'a', 'claude-opus-5-5', RESET)
  h.setStrategy('gemini')

  expect(await h.runSwitch([opusCut])).toBeUndefined()
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.settings().accountCooldowns?.antigravity?.[agyCooldownKey('a', '3p')]).toBe(RESET)
})

it('still rotates root prediction-denied switch-only cuts in an excluded quota pool', async () => {
  const h = await createAgyHarness(root)
  const base = await h.makeCut('chat-opus-pred', 'a', 'claude-opus-5-5', null)
  const predictionDenied = { ...base, cut: { ...base.cut, switchOnly: true as const } }
  h.setStrategy('gemini')

  const outcome = await h.runSwitch([predictionDenied])
  expect(outcome && !('reasons' in outcome)).toBe(true)
  expect(h.vault().selectedAccountId).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity?.[agyCooldownKey('a', '3p')]).toBeUndefined()
})

it('records onward quota cooldown and stops an open onward walk when an excluded-pool quota cut skips rotation', async () => {
  const h = await createAgyHarness(root)
  const cut = await h.makeCut('chat-opus-onward-stop', 'a', 'claude-opus-5-5', RESET)
  h.setStrategy('either')
  expect((await h.runSwitch([cut])) && h.vault().selectedAccountId).toBe('b')

  h.setStrategy('gemini')
  const onwardAt = NOW + 1_000
  const onwardResetsAt = onwardAt + 60_000
  const onwardCut = {
    ...cut,
    launchedAccountId: 'b',
    onward: {
      accountId: 'b',
      signedOutAt: onwardAt,
      cause: 'quota' as const,
      resetsAt: onwardResetsAt
    }
  }
  expect(await h.runSwitch([onwardCut], onwardAt)).toBeUndefined()
  expect(h.vault().selectedAccountId).toBe('b')
  expect(h.settings().accountCooldowns?.antigravity?.[agyCooldownKey('b', '3p')]).toBe(
    onwardResetsAt
  )

  const cutId = agyCutId(onwardCut)
  const handled = readAutomaticAccountSwitchHandledCuts(h.settings(), 'antigravity')
  expect(readHandledSwitchRoot(handled, cutId)).toMatchObject({ present: true, stopped: true })
  expect(
    isSignedOutContinueBlockedOnHost(
      h.settings(),
      'antigravity',
      'b',
      0,
      onwardAt,
      'a',
      cutId,
      'quota'
    )
  ).toBe(true)
})

it('stops processing further excluded onward cuts when strategy changes during flush', async () => {
  let flushes = 0
  let setStrategyRef: ((strategy: 'either' | 'gemini' | '3p') => void) | undefined
  const h = await createAgyHarness(root, {
    onFlushState: () => {
      flushes += 1
      if (flushes === 1) {
        setStrategyRef?.('either')
      }
    }
  })
  setStrategyRef = h.setStrategy

  const first = await h.makeCut('chat-opus-flush-1', 'a', 'claude-opus-5-5', RESET)
  const second = await h.makeCut('chat-opus-flush-2', 'a', 'claude-opus-5-5', RESET)
  h.setStrategy('either')
  expect((await h.runSwitch([first, second])) && h.vault().selectedAccountId).toBe('b')

  flushes = 0
  h.setStrategy('gemini')
  const onwardAt = NOW + 1_000
  const onward1 = {
    ...first,
    launchedAccountId: 'b',
    onward: {
      accountId: 'b',
      signedOutAt: onwardAt,
      cause: 'quota' as const,
      resetsAt: onwardAt + 60_000
    }
  }
  const onward2 = {
    ...second,
    launchedAccountId: 'b',
    onward: {
      accountId: 'b',
      signedOutAt: onwardAt,
      cause: 'quota' as const,
      resetsAt: onwardAt + 60_000
    }
  }
  expect(await h.runSwitch([onward1, onward2], onwardAt)).toBeUndefined()

  const handled = readAutomaticAccountSwitchHandledCuts(h.settings(), 'antigravity')
  expect(readHandledSwitchRoot(handled, agyCutId(onward1)).stopped).toBe(true)
  expect(readHandledSwitchRoot(handled, agyCutId(onward2)).stopped).toBe(false)
})

it('still rotates signed-out onward hops under gemini strategy and enforces 3p-only strategy', async () => {
  const hSignedOut = await createAgyHarness(root)
  const cut = await hSignedOut.makeCut('chat-opus-so', 'a', 'claude-opus-5-5', RESET)
  hSignedOut.setStrategy('either')
  expect((await hSignedOut.runSwitch([cut])) && hSignedOut.vault().selectedAccountId).toBe('b')
  hSignedOut.setStrategy('gemini')
  const onward = { accountId: 'b', signedOutAt: NOW + 1_000, cause: 'signed-out' as const }
  const moved = await hSignedOut.runSwitch(
    [{ ...cut, launchedAccountId: 'b', onward }],
    NOW + 1_000
  )
  expect(moved && !('reasons' in moved) && hSignedOut.vault().selectedAccountId).toBe('c')

  const root3p = await mkdtemp(join(tmpdir(), 'orca-agy-strategy-3p-'))
  try {
    const h3p = await createAgyHarness(root3p)
    h3p.setStrategy('3p')
    const g = await h3p.makeCut('chat-g-3p', 'a', 'gemini-4-neon-high', RESET)
    const o = await h3p.makeCut('chat-o-3p', 'a', 'claude-opus-5-5', RESET)
    expect(await h3p.runSwitch([g])).toBeUndefined()
    expect(h3p.vault().selectedAccountId).toBe('a')
    expect((await h3p.runSwitch([o])) && h3p.vault().selectedAccountId).toBe('b')
  } finally {
    await rm(root3p, { recursive: true, force: true })
  }
})
