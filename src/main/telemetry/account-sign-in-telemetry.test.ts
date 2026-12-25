import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../shared/agent-accounts/codex/codex-auth-errors'
import {
  ANTIGRAVITY_ACCOUNT_INELIGIBLE,
  ANTIGRAVITY_SUBSCRIPTION_REQUIRED
} from '../../shared/agent-accounts/antigravity/antigravity-sign-in-sentences'
import type { Store } from '../persistence/loading-store/store'
import {
  classifySignInError,
  createAntigravitySignInAttempt,
  createSignInTracker
} from './account-sign-in-telemetry'
import { telemetryEventSampleRate } from './event-sampling'
import { validate } from './validator'
import { initTelemetry, shutdownTelemetry } from './client'

type Captured = { event: string; properties: Record<string, unknown> }
const { captured, agyState } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const capturedList: Captured[] = []
  const agyHolder: { child: unknown } = { child: null }
  return { captured: capturedList, agyState: agyHolder }
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture(msg: Captured) {
      captured.push(msg)
    }
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))

vi.mock('@orca/process-host', () => ({
  spawnProcess: () => agyState.child
}))

import {
  antigravitySignInReleased,
  cancelAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
} from '../antigravity/antigravity-chat-sign-in'

function makeStore(optedIn: boolean | null): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    telemetry: {
      installId: 'install-sign-in-test',
      optedIn,
      existedBeforeTelemetryRelease: false
    }
  }
  const stub = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    getActivityBarPosition: () => 'left'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the Store methods called by initTelemetry and track.
  return stub as unknown as Store
}

function fakeAgyChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })
}

const signInEvents = () => captured.filter((c) => c.event === 'account_sign_in_result')

describe('account_sign_in_result telemetry', () => {
  const savedEnv = {
    CI: process.env.CI,
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
    ORCA_TELEMETRY_DISABLED: process.env.ORCA_TELEMETRY_DISABLED
  }

  beforeEach(async () => {
    delete process.env.CI
    delete process.env.DO_NOT_TRACK
    delete process.env.ORCA_TELEMETRY_DISABLED
    captured.length = 0
    const startCallbacks: (() => void)[] = []
    initTelemetry(makeStore(true), (fn) => {
      startCallbacks.push(fn)
      return () => {}
    })
    startCallbacks[0]?.()
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(async () => {
    await antigravitySignInReleased()
    await shutdownTelemetry()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
    vi.restoreAllMocks()
  })

  it('validates closed enums, rejects extra fields, and is unsampled', () => {
    expect(
      validate('account_sign_in_result', {
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'ok',
        runtime: 'local'
      }).ok
    ).toBe(true)
    expect(
      validate('account_sign_in_result', {
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'ok',
        runtime: 'local',
        email: 'user@example.com'
      }).ok
    ).toBe(false)
    expect(
      telemetryEventSampleRate('account_sign_in_result', {}, Date.now(), () => undefined)
    ).toBe(1)
  })

  it('records ok exactly once with platform included automatically', async () => {
    const tracker = createSignInTracker('claude', () => [])
    await tracker.watch('copy_link', { runtime: 'wsl' }, Promise.resolve('done'))
    const events = signInEvents()
    expect(events).toHaveLength(1)
    expect(events[0]!.properties).toMatchObject({
      provider: 'claude',
      kind: 'add',
      way: 'copy_link',
      result: 'ok',
      runtime: 'wsl',
      platform: process.platform
    })
  })

  it('records closed_early exactly once for Claude and Codex', async () => {
    const claude = createSignInTracker('claude', () => [])
    await expect(
      claude.watch('browser', {}, Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)))
    ).rejects.toThrow()
    const codex = createSignInTracker('codex', () => [{ id: 'acct-1', managedHomeRuntime: 'host' }])
    await expect(
      codex.watch(
        'browser',
        { accountId: 'acct-1' },
        Promise.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE))
      )
    ).rejects.toThrow()
    expect(signInEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'closed_early',
        runtime: 'local'
      }),
      expect.objectContaining({
        provider: 'codex',
        kind: 'sign_in_again',
        way: 'browser',
        result: 'closed_early',
        runtime: 'local'
      })
    ])
  })

  it('records cancelled exactly once when not replaced', async () => {
    const tracker = createSignInTracker('codex', () => [])
    await expect(
      tracker.watch('device', {}, Promise.reject(new Error(CODEX_LOGIN_CANCELLED_MESSAGE)), {
        signal: new AbortController().signal,
        stopped: () => 'cancelled'
      })
    ).rejects.toThrow()
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'codex',
      kind: 'add',
      way: 'device',
      result: 'cancelled',
      runtime: 'local'
    })
  })

  it('records replaced exactly once when superseded by a newer sign-in attempt', async () => {
    const tracker = createSignInTracker('claude', () => [
      { id: 'wsl-1', managedAuthRuntime: 'wsl' }
    ])
    const first = Promise.withResolvers<void>()
    tracker.setCancel(() => {
      first.reject(new Error('Claude sign-in was cancelled.'))
      return true
    })
    const p1 = tracker.watch('browser', { accountId: 'wsl-1' }, first.promise)
    tracker.supersede(true)
    await expect(p1).rejects.toThrow()
    await tracker.watch('pasted_code', {}, Promise.resolve())
    expect(signInEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({
        provider: 'claude',
        kind: 'sign_in_again',
        way: 'browser',
        result: 'replaced',
        runtime: 'wsl'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'pasted_code',
        result: 'ok',
        runtime: 'local'
      })
    ])
  })

  it('records timeout exactly once across timer, app-server, and host channel timeouts', async () => {
    const tracker = createSignInTracker('codex', () => [])
    await expect(
      tracker.watch(
        'browser',
        {},
        Promise.reject(new Error('Codex sign-in took too long to finish. Please try again.'))
      )
    ).rejects.toThrow()
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'codex',
      result: 'timeout'
    })
    const appTimeout = Object.assign(new Error('session exceeded'), {
      name: 'CodexAppServerTimeoutError'
    })
    expect(classifySignInError(appTimeout)).toBe('timeout')
    expect(classifySignInError(new Error('Claude sign-in was cancelled.'), false, 'noPrompt')).toBe(
      'timeout'
    )
    expect(classifySignInError(new Error('Claude sign-in was cancelled.'), false, 'silent')).toBe(
      'timeout'
    )
  })

  it('records refused exactly once for OAuth denials, duplicates, and policy refusals', async () => {
    const tracker = createSignInTracker('claude', () => [])
    await expect(
      tracker.watch(
        'browser',
        {},
        Promise.reject(new Error('This Claude account is already added.'))
      )
    ).rejects.toThrow()
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'claude',
      result: 'refused'
    })
    expect(classifySignInError(new Error('Claude sign-in was denied. Please try again.'))).toBe(
      'refused'
    )
    expect(
      classifySignInError(
        new Error('Orca cannot add a Codex OAuth account while ~/.codex/config.toml pins x.')
      )
    ).toBe('refused')
    expect(classifySignInError({ error: 'verify', verificationRequired: true })).toBe('refused')
    expect(classifySignInError({ error: ANTIGRAVITY_SUBSCRIPTION_REQUIRED })).toBe('refused')
    expect(classifySignInError({ error: ANTIGRAVITY_ACCOUNT_INELIGIBLE })).toBe('refused')
  })

  it('records error exactly once for unexpected failures', async () => {
    const tracker = createSignInTracker('claude', () => [])
    await expect(
      tracker.watch('browser', {}, Promise.reject(new Error('Claude command exited with code 1.')))
    ).rejects.toThrow()
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'claude',
      result: 'error'
    })
  })

  it('emits Antigravity sign-in results once per flow and respects opt-out', async () => {
    const attempt = createAntigravitySignInAttempt(true)
    attempt.setWay('browser')
    attempt.finishPhase('signedIn')
    attempt.finishPhase('failed')
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'antigravity',
      kind: 'sign_in_again',
      way: 'browser',
      result: 'ok',
      runtime: 'local'
    })

    // Live Antigravity flow cancellation emits cancelled once (not error in finally).
    captured.length = 0
    const child = fakeAgyChild()
    agyState.child = child
    const { flowId } = startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() },
      'owner-1'
    )
    await vi.waitFor(() =>
      expect(readAntigravityChatSignInStatus('owner-1').flow?.phase).toBe('starting')
    )
    const cancelling = cancelAntigravityChatSignIn('owner-1', flowId)
    child.emit('close', null, 'SIGTERM')
    await cancelling
    expect(signInEvents()).toHaveLength(1)
    expect(signInEvents()[0]!.properties).toMatchObject({
      provider: 'antigravity',
      kind: 'add',
      way: 'pasted_code',
      result: 'cancelled',
      runtime: 'local'
    })

    // Opt-out suppresses transmission.
    captured.length = 0
    await shutdownTelemetry()
    initTelemetry(makeStore(false), (fn) => {
      fn()
      return () => {}
    })
    const optedOut = createSignInTracker('claude', () => [])
    await optedOut.watch('browser', {}, Promise.resolve())
    expect(signInEvents()).toHaveLength(0)
  })
})
