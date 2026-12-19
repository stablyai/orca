import { describe, expect, it } from 'vitest'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import { prepareRendererConsentTelemetryProps } from '../ipc/telemetry'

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

  it('restricts renderer consent telemetry to desktop_card desktop combinations and stamps main context', () => {
    const newProfile = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
    expect(
      prepareRendererConsentTelemetryProps(
        'agent_hook_consent_prompt_shown',
        {
          agent: 'codex',
          surface: 'desktop_card',
          launch_source: 'desktop',
          host_kind: 'ssh',
          agent_hook_consent_rollout_v1: 'treatment',
          agent_hook_consent_active: false
        },
        newProfile,
        true
      )
    ).toEqual({
      agent: 'codex',
      surface: 'desktop_card',
      launch_source: 'desktop',
      agent_hook_consent_rollout_v1: 'unassigned',
      agent_hook_consent_active: true,
      host_kind: 'local'
    })
    expect(
      prepareRendererConsentTelemetryProps(
        'agent_hook_consent_prompt_action',
        {
          agent: 'codex',
          surface: 'desktop_card',
          launch_source: 'desktop',
          action: 'dont_ask_again',
          elapsed_ms: 5
        },
        newProfile,
        true
      )
    ).not.toBeNull()

    const rejected: [
      'agent_hook_consent_prompt_shown' | 'agent_hook_consent_prompt_action',
      Record<string, unknown>,
      boolean
    ][] = [
      [
        'agent_hook_consent_prompt_action',
        {
          agent: 'codex',
          surface: 'settings',
          launch_source: 'desktop',
          action: 'install_all',
          elapsed_ms: 1
        },
        true
      ],
      [
        'agent_hook_consent_prompt_action',
        {
          agent: 'codex',
          surface: 'desktop_card',
          launch_source: 'cli',
          action: 'install',
          elapsed_ms: 1
        },
        true
      ],
      [
        'agent_hook_consent_prompt_action',
        {
          agent: 'codex',
          surface: 'desktop_card',
          launch_source: 'desktop',
          action: 'settings_remove',
          elapsed_ms: 1
        },
        true
      ],
      [
        'agent_hook_consent_prompt_shown',
        { agent: 'codex', surface: 'settings', launch_source: 'desktop' },
        true
      ],
      [
        'agent_hook_consent_prompt_shown',
        { agent: 'codex', surface: 'desktop_card', launch_source: 'desktop' },
        false
      ]
    ]
    for (const [eventName, payload, active] of rejected) {
      expect(
        prepareRendererConsentTelemetryProps(eventName, payload, newProfile, active)
      ).toBeNull()
    }
    expect(
      prepareRendererConsentTelemetryProps(
        'agent_hook_consent_prompt_shown',
        { agent: 'codex', surface: 'desktop_card', launch_source: 'desktop' },
        {},
        true
      )
    ).toBeNull()
  })
})
