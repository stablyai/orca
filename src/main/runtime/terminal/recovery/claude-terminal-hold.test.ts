import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { Store } from '../../../persistence/loading-store/store'
import { initTelemetry, shutdownTelemetry } from '../../../telemetry/client'
import { validate } from '../../../telemetry/validator'
import { runAgentTurn } from '../../../automations/observation/automation-run-agent-evidence'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { createClaudeHookGate } from './terminal-usage-limit-gate.test-fixture'

type CapturedTelemetry = { event: string; properties: Record<string, unknown> }
const captured = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  return [] as CapturedTelemetry[]
})

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.5.0',
    isPackaged: () => false,
    getPath: tmpdir
  }),
  hasAppEnvironment: () => true
}))
vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture = (msg: CapturedTelemetry) => void captured.push(msg)
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))

async function withTelemetry(run: () => Promise<void>) {
  for (const k of ['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS']) {
    vi.stubEnv(k, undefined)
  }
  captured.length = 0
  const defaults = getDefaultSettings('/tmp')
  let settings: GlobalSettings = {
    ...defaults,
    telemetry: {
      ...defaults.telemetry,
      installId: '11111111-1111-4111-8111-111111111111',
      optedIn: true,
      existedBeforeTelemetryRelease: false
    }
  }
  const storeObj = {
    getSettings: () => settings,
    updateSettings: (p: Partial<GlobalSettings>) => void (settings = { ...settings, ...p }),
    getActivityBarPosition: () => 'left' as const
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store test double for telemetry capture
  const store = storeObj as unknown as Store
  const starts: (() => void)[] = []
  initTelemetry(store, (fn) => (starts.push(fn), () => {}))
  starts[0]?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  try {
    await run()
  } finally {
    await shutdownTelemetry()
    vi.unstubAllEnvs()
  }
}

const HOLD_SENTENCE =
  "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted"
const HOLD_WITH_REF = `${HOLD_SENTENCE} (Reference: TS-12345678-1234-4123-8123-123456789abc)`

it('continues on C when B is on hold (typed or untyped StopFailure) and ignores non-hold stops', async () => {
  for (const payload of [
    {
      hook_event_name: 'StopFailure',
      error: 'account_on_hold',
      last_assistant_message: HOLD_WITH_REF
    },
    { hook_event_name: 'StopFailure', error_details: HOLD_SENTENCE }
  ]) {
    await withTelemetry(async () => {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        await g.followupAndAccept(PANE, 0)
        await g.post(PANE, payload)
        expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
        expect(
          captured.filter(
            (e) =>
              e.event === 'automatic_account_switch_continued' &&
              e.properties.result === 'failed_other'
          )
        ).toHaveLength(0)
        const attempts = captured.filter(
          (e) => e.event === 'automatic_account_switch_attempt' && e.properties.onward === true
        )
        expect(attempts).toHaveLength(1)
        const { provider, surface, outcome, onward, refusal, hop, runtime } =
          attempts[0]!.properties
        const attemptProps = { provider, surface, outcome, onward, refusal, hop, runtime }
        expect(attemptProps).toMatchObject({
          provider: 'claude',
          surface: 'terminal',
          outcome: 'moved',
          onward: true,
          refusal: 'hold'
        })
        expect(validate('automatic_account_switch_attempt', attemptProps).ok).toBe(true)
      } finally {
        g.cleanup()
      }
    })
  }
  for (const payload of [
    { hook_event_name: 'StopFailure', error_details: `Quoted: ${HOLD_SENTENCE}` },
    {
      hook_event_name: 'StopFailure',
      error: 'authentication_failed',
      last_assistant_message: 'API Error: 403 Forbidden'
    }
  ]) {
    const g = await createClaudeHookGate()
    try {
      await g.triggerQuotaOnA(PANE)
      await g.followupAndAccept(PANE, 0)
      await g.post(PANE, payload)
      expect(g.moves).toEqual(['1:acc-b'])
    } finally {
      g.cleanup()
    }
  }
})

it('finding 3: keeps untyped StopFailure hold private to terminal recovery without leaking unrelated prose to automations', async () => {
  const g = await createClaudeHookGate()
  try {
    await g.triggerQuotaOnA(PANE)
    await g.followupAndAccept(PANE, 0)
    await g.post(PANE, {
      hook_event_name: 'StopFailure',
      error_details: HOLD_SENTENCE,
      last_assistant_message: 'I finished the first step'
    })
    expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
    const row = g.detector.latestRow(PANE)!
    expect(row.mainAgent?.outcome).toBe('failure')
    expect(row.mainAgent?.failure).toBeUndefined()
    expect(row.claudeUntypedHold).toBe(HOLD_SENTENCE)
    // Automation evidence sees the same failure shape as main (no unrelated prose or details disclosure).
    const turn = runAgentTurn(
      {
        getAgentStatusRowsForPane: () => [row],
        getAcceptedReply: () => undefined,
        subscribeStatusChanges: () => () => {},
        agentCommandsForRun: () => []
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runAgentTurn only reads terminalPaneKey and dispatchedAt
      { terminalPaneKey: PANE, dispatchedAt: 0 } as unknown as AutomationRun,
      0
    )
    expect(turn?.failure?.providerDetail).toBeUndefined()
    expect(turn?.reply).toBeNull()
  } finally {
    g.cleanup()
  }
})
