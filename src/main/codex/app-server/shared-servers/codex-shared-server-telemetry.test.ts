import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearHostQuitPending } from '../../../host/host-shutdown-state'
import { Store } from '../../../persistence/loading-store/store'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { registerCodexServerTelemetry } from '../../../startup/main-process-observers'
import { initTelemetry, setOptIn, shutdownTelemetry } from '../../../telemetry/client'
import {
  reportCodexServerLaunch,
  setCodexServerLaunchTelemetry,
  setCodexServerStartedTelemetry,
  setCodexSharedServerProblemTelemetry
} from '../codex-server-launch-telemetry'
import { chat, fakeCodex, launch } from './codex-shared-server-pool-fixture'

type CapturedTelemetry = { event: string; properties: Record<string, unknown> }
const { capturedTelemetry } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const list: CapturedTelemetry[] = []
  return { capturedTelemetry: list }
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture(msg: CapturedTelemetry) {
      capturedTelemetry.push(msg)
    }
    optIn = () => {
      this.optedOut = false
      return Promise.resolve()
    }
    optOut = () => {
      this.optedOut = true
      return Promise.resolve()
    }
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))

afterEach(async () => {
  await shutdownTelemetry()
  capturedTelemetry.length = 0
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  clearHostQuitPending()
  installProviderRelayRoute(null)
  setCodexServerLaunchTelemetry(undefined)
  setCodexServerStartedTelemetry(undefined)
  setCodexSharedServerProblemTelemetry(undefined)
})

describe('shared Codex server isolation and telemetry', () => {
  it('never shares a server across different OPENAI_API_KEY values for the same home and binary', async () => {
    const { servers, pool } = fakeCodex()
    const base = launch('/home/a/.codex')
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-a' } },
      chat().handlers,
      { sessionId: 'api-a', skillRoots: [] }
    )
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-b' } },
      chat().handlers,
      { sessionId: 'api-b', skillRoots: [] }
    )
    expect(servers).toHaveLength(2)
  })

  it('still reports an unexpected stop when the matching server start is sampled out', async () => {
    for (const envVar of [
      'DO_NOT_TRACK',
      'ORCA_TELEMETRY_DISABLED',
      'CI',
      'GITHUB_ACTIONS',
      'GITLAB_CI',
      'CIRCLECI',
      'TRAVIS',
      'BUILDKITE',
      'JENKINS_URL',
      'TEAMCITY_VERSION'
    ]) {
      vi.stubEnv(envVar, '')
    }
    const store = new Store({
      serializedState: JSON.stringify({
        settings: {
          telemetry: {
            installId: '11111111-1111-4111-8111-111111111111',
            optedIn: true,
            existedBeforeTelemetryRelease: false,
            sharingWasOff: false
          }
        }
      })
    })
    let startClient: (() => void) | undefined
    initTelemetry(store, (fn) => {
      startClient = fn
      return () => {}
    })
    startClient?.()
    registerCodexServerTelemetry()

    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const { servers, pool } = fakeCodex()
    await pool.open(launch('/home/sampled-out/.codex'), chat().handlers, {
      sessionId: 'sampled-out',
      skillRoots: []
    })
    servers[0]!.crash()

    await vi.waitFor(() =>
      expect(
        capturedTelemetry.filter((entry) => entry.event === 'codex_shared_server_problem')
      ).toHaveLength(1)
    )
    expect(
      capturedTelemetry.filter((entry) => entry.event === 'codex_server_started')
    ).toHaveLength(0)
    expect(
      capturedTelemetry.find((entry) => entry.event === 'codex_shared_server_problem')?.properties
    ).toMatchObject({ reason: 'crashed', stage: 'running', mode: 'shared' })

    random.mockReturnValue(0.005)
    await pool.open(launch('/home/sampled-in/.codex'), chat().handlers, {
      sessionId: 'sampled-in',
      skillRoots: []
    })
    expect(
      capturedTelemetry.filter((entry) => entry.event === 'codex_server_started')
    ).toHaveLength(1)
    expect(
      capturedTelemetry.find((entry) => entry.event === 'codex_server_started')?.properties
    ).toMatchObject({ mode: 'shared', relayed: false, sample_rate: 0.01 })
  })

  it('notes a sampled-out Codex server launch once recording is enabled instead of retrying', async () => {
    for (const envVar of [
      'DO_NOT_TRACK',
      'ORCA_TELEMETRY_DISABLED',
      'CI',
      'GITHUB_ACTIONS',
      'GITLAB_CI',
      'CIRCLECI',
      'TRAVIS',
      'BUILDKITE',
      'JENKINS_URL',
      'TEAMCITY_VERSION'
    ]) {
      vi.stubEnv(envVar, '')
    }
    const store = new Store({
      serializedState: JSON.stringify({
        settings: {
          telemetry: {
            installId: '11111111-1111-4111-8111-111111111111',
            optedIn: false,
            existedBeforeTelemetryRelease: false,
            sharingWasOff: true
          }
        }
      })
    })
    let startClient: (() => void) | undefined
    initTelemetry(store, (fn) => {
      startClient = fn
      return () => {}
    })
    startClient?.()
    registerCodexServerTelemetry()

    const random = vi.spyOn(Math, 'random').mockReturnValue(0.05)
    reportCodexServerLaunch('fallback', 'uncontained')
    expect(
      capturedTelemetry.filter((entry) => entry.event === 'codex_server_launched')
    ).toHaveLength(0)

    await setOptIn('settings', true)
    random.mockReturnValue(0.5)
    reportCodexServerLaunch('shared')
    random.mockReturnValue(0.05)
    reportCodexServerLaunch('shared')
    expect(
      capturedTelemetry.filter((entry) => entry.event === 'codex_server_launched')
    ).toHaveLength(0)

    reportCodexServerLaunch('fallback', 'uncontained')
    const launched = capturedTelemetry.filter((entry) => entry.event === 'codex_server_launched')
    expect(launched).toHaveLength(1)
    expect(launched[0]?.properties).toMatchObject({
      mode: 'fallback',
      reason: 'uncontained',
      sample_rate: 0.1
    })
  })
})
