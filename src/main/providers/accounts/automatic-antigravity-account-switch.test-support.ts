import { restoreReplacementModel } from '../../acp/options/acp-new-session-model'
import { applyAcpSessionOption } from '../../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../../acp/options/acp-structured-options'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validate } from '../../telemetry/validator'
import { expect, afterEach, beforeEach, vi } from 'vitest'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import type * as telemetryClient from '../../telemetry/client'
import {
  createAgyHarness as createHarness,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'

const events = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
export const tracked = events
vi.mock('../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => {
    events.push({ event, props })
    return true
  }
}))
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

export let root: string
export const createAgyHarness = (options?: Parameters<typeof createHarness>[1]) =>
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
  tracked.length = 0
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  stopAgyHarnessRateLimits()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

export function expectModelRecoveryTelemetry() {
  const findEvent = (event: string) =>
    tracked.find((e) => e.event === event && e.props.onward_cause === 'model-unavailable')?.props
  const [onwardAttempt, onwardContinued] = [
    findEvent('automatic_account_switch_attempt'),
    findEvent('automatic_account_switch_continued')
  ]
  expect(onwardAttempt).toEqual({
    provider: 'antigravity',
    surface: 'chat',
    runtime: 'local',
    outcome: 'moved',
    onward: true,
    onward_cause: 'model-unavailable',
    hop: 2,
    previous: 'moved'
  })
  expect(onwardContinued).toEqual({
    commands_running: true,
    provider: 'antigravity',
    surface: 'chat',
    hop: 2,
    onward_cause: 'model-unavailable',
    result: 'turn_started',
    recover_ms_bucket: '<10s'
  })
  expect(validate('automatic_account_switch_attempt', onwardAttempt!).ok).toBe(true)
  expect(validate('automatic_account_switch_continued', onwardContinued!).ok).toBe(true)
}

export const waitingScenarios = [
  'again-a',
  'model-pick',
  'peer-move',
  'slow-peer',
  'ten',
  'a-first',
  'b-first',
  'restart',
  'worker',
  'mail',
  'manual'
] as const
export type ModelRefusalScenario =
  | (typeof waitingScenarios)[number]
  | 'again-c'
  | 'denied'
  | 'budget'
  | 'twice'
  | 'long-quota'
  | 'fallback-to-c'
  | 'unconfirmed-refusal'
  | 'reset-during-prepare'

type ReplacementInput = Parameters<typeof restoreReplacementModel>[0]

export function failReplacementModel(
  MODEL: string,
  mode: 'missing' | 'timeout',
  inherited: boolean
) {
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  const other = { modelId: 'other-model', name: 'Other' }
  const availableModels = mode === 'timeout' ? [other, { modelId: MODEL, name: MODEL }] : [other]
  options.adoptSession({ models: { currentModelId: other.modelId, availableModels } }, 'new')
  const signal = new AbortController().signal
  const never = () => new Promise<never>(() => {})
  const connection = { exited: false, closed: false, setModel: never, setConfigOption: never }
  return restoreReplacementModel(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel only reads spec, resume, intendedOptions, and connection exited/closed.
      launch: {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        resume: { cursor: JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL }) }
      } as unknown as ReplacementInput['launch'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel only reads exited and closed on connection.
      connection: connection as unknown as ReplacementInput['connection'],
      options,
      acquire: { options: inherited ? {} : { model: MODEL } },
      deps: {},
      signal
    },
    ANTIGRAVITY_LAUNCH_SPEC.conversationBackend,
    (key, value) =>
      applyAcpSessionOption(
        { spec: ANTIGRAVITY_LAUNCH_SPEC, connection, options },
        { key, value },
        { agent: ANTIGRAVITY_LAUNCH_SPEC.agent, timeoutMs: 10, signal }
      )
  )
}
