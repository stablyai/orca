import { describe, expect, it } from 'vitest'
import {
  agentHookBirthAdmission,
  type AgentHookAdmission
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { commonPropsSchema } from '../../shared/telemetry/telemetry-event-classification'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import { Store } from '../persistence/loading-store/store'
import { experimentCohortProps } from './experiment-cohort-props'

const baseContext = {
  agent_hook_consent_rollout_v1: 'unassigned',
  agent_hook_consent_active: false,
  host_kind: 'local'
} as const

describe('agent hook consent telemetry schemas', () => {
  it('validates all six registered consent schemas and rejects undeclared keys, paths, and invalid states', () => {
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'new',
        reason: 'clean',
        duration_ms: 12
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'new',
        reason: 'clean',
        rollout_config: 'fetched',
        duration_ms: 12
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'new',
        reason: 'clean',
        rollout_config: 'bogus',
        duration_ms: 12
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'existing',
        reason: 'footprint_present',
        rollout_config: 'cached',
        duration_ms: 12
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'new',
        reason: 'timeout',
        duration_ms: 12
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'unknown',
        reason: 'timeout',
        duration_ms: 86_400_001
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_profile_checked.safeParse({
        ...baseContext,
        outcome: 'unknown',
        reason: 'footprint_unknown',
        duration_ms: 1,
        path: '/Users/alice/.claude/settings.json'
      }).success
    ).toBe(false)

    expect(
      eventSchemas.agent_hook_consent_prompt_shown.safeParse({
        ...baseContext,
        agent: 'opencode2',
        surface: 'desktop_card',
        launch_source: 'orchestration'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_consent_prompt_shown.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'cli_non_interactive',
        launch_source: 'cli'
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_consent_prompt_shown.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'desktop_card',
        launch_source: 'desktop',
        presentation: 'record_only'
      }).success
    ).toBe(false)

    expect(
      eventSchemas.agent_hook_consent_prompt_action.safeParse({
        ...baseContext,
        agent: 'prime-agent',
        surface: 'settings',
        launch_source: 'mobile',
        action: 'settings_remove',
        elapsed_ms: 400
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_consent_prompt_action.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'desktop_card',
        launch_source: 'desktop',
        action: 'install'
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_consent_prompt_action.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'desktop_card',
        launch_source: 'desktop',
        action: 'install_all'
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_consent_prompt_action.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'cli_non_interactive',
        launch_source: 'cli',
        action: 'install'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_consent_prompt_action.safeParse({
        ...baseContext,
        agent: 'claude',
        surface: 'cli_non_interactive',
        launch_source: 'cli',
        action: 'install',
        elapsed_ms: 10
      }).success
    ).toBe(false)

    expect(
      eventSchemas.agent_hook_install_result.safeParse({
        ...baseContext,
        host_kind: 'server',
        agent: 'codex',
        launch_source: 'automatic',
        result: 'installed',
        state: 'partial'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_install_result.safeParse({
        ...baseContext,
        agent: 'codex',
        launch_source: 'desktop',
        result: 'skipped',
        skip_reason: 'not_consented'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_install_result.safeParse({
        ...baseContext,
        agent: 'codex',
        launch_source: 'desktop',
        result: 'skipped'
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_install_result.safeParse({
        ...baseContext,
        agent: 'codex',
        launch_source: 'desktop',
        result: 'installed',
        skip_reason: 'not_consented'
      }).success
    ).toBe(false)

    expect(
      eventSchemas.agent_hook_install_failed.safeParse({
        agent: 'claude',
        error_message: 'EACCES'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_install_failed.safeParse({
        ...baseContext,
        agent: 'pi',
        error_message: 'unknown',
        failure_kind: 'not_installed'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_install_failed.safeParse({
        agent: 'claude',
        error_message: 'EACCES: /Users/alice/.claude/settings.json'
      }).success
    ).toBe(false)

    expect(
      eventSchemas.agent_hook_consent_error.safeParse({
        ...baseContext,
        host_kind: 'wsl',
        stage: 'admission_read',
        reason: 'invalid_data'
      }).success
    ).toBe(true)
    expect(
      eventSchemas.agent_hook_consent_error.safeParse({
        ...baseContext,
        stage: 'admission_write',
        reason: '/tmp/secret'
      }).success
    ).toBe(false)
    expect(
      eventSchemas.agent_hook_consent_error.safeParse({
        ...baseContext,
        stage: 'admission_write',
        reason: 'io',
        extra: true
      }).success
    ).toBe(false)
  })

  it('includes agent_hook_consent_rollout_v1 in common props only when active with a saved arm', () => {
    const common = {
      app_version: '1.5.0',
      platform: 'linux',
      arch: 'x64',
      os_release: '6.0.0',
      install_id: 'install-1',
      session_id: 'session-1',
      orca_channel: 'stable' as const
    }
    const makeStore = (agentHookAdmission?: AgentHookAdmission) =>
      new Store({
        serializedState: JSON.stringify({
          settings: {
            telemetry: { installId: 'install-1' },
            ...(agentHookAdmission ? { agentHookAdmission } : {})
          }
        })
      })

    const treatmentStore = makeStore(agentHookBirthAdmission('treatment'))
    const controlStore = makeStore(agentHookBirthAdmission('control'))
    const existingStore = makeStore(undefined)

    // Switch off emits undefined for every profile.
    expect(
      experimentCohortProps(treatmentStore, false).agent_hook_consent_rollout_v1
    ).toBeUndefined()
    expect(experimentCohortProps(existingStore, true).agent_hook_consent_rollout_v1).toBeUndefined()
    expect(experimentCohortProps(treatmentStore, true).agent_hook_consent_rollout_v1).toBe(
      'treatment'
    )
    expect(experimentCohortProps(controlStore, true).agent_hook_consent_rollout_v1).toBe('control')
    expect(
      commonPropsSchema.safeParse({ ...common, ...experimentCohortProps(treatmentStore, true) })
        .success
    ).toBe(true)
    expect(
      commonPropsSchema.safeParse({ ...common, agent_hook_consent_rollout_v1: 'unassigned' })
        .success
    ).toBe(false)
  })
})
