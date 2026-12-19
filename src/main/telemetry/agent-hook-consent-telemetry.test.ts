import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { AgentHookConsentTelemetryContext } from '../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import {
  classifyAgentHookConsentErrorReason,
  classifyAgentHookInstallFailureKind
} from '../../shared/telemetry/agent-hook-consent-telemetry'
import {
  _resetAgentHookBirthProofForTests,
  startAgentHookBirthProof
} from '../agent-hooks/installation/agent-hook-birth-proof'

const trackMock = vi.fn((_name: unknown, _props: unknown) => true)

vi.mock('./client', () => ({
  track: (name: unknown, props: unknown) => trackMock(name, props)
}))

import {
  initializeAgentHookConsentTelemetry,
  recordManagedHookInstallFailure,
  reportMalformedStoredAgentHookAdmission
} from '../agent-hooks/installation/install-telemetry'

const baseContext: AgentHookConsentTelemetryContext = {
  agent_hook_consent_rollout_v1: 'unassigned',
  agent_hook_consent_active: false,
  host_kind: 'local'
}

afterEach(() => {
  trackMock.mockReset()
  trackMock.mockReturnValue(true)
  _resetAgentHookBirthProofForTests()
})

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

    // Legacy 2-field payload stays valid; extended optional context works; raw paths are rejected.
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
        failure_kind: 'not_installed',
        launch_source: 'desktop',
        surface: 'desktop_card'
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
        reason: '/tmp/secret',
        extra: true
      }).success
    ).toBe(false)
  })
})

describe('consent telemetry helpers and post-init delivery', () => {
  it('keeps legacy agent_hook_install_failed payload unchanged when switch is off and adds context when active', () => {
    const err = Object.assign(new Error('denied /Users/alice/.claude'), { code: 'EACCES' })
    recordManagedHookInstallFailure('claude', err, {
      context: { ...baseContext, agent_hook_consent_active: true },
      launchSource: 'desktop'
    })
    expect(trackMock).toHaveBeenLastCalledWith('agent_hook_install_failed', {
      agent: 'claude',
      error_message: 'EACCES'
    })

    recordManagedHookInstallFailure('claude', err, {
      active: true,
      context: { ...baseContext, agent_hook_consent_active: true },
      launchSource: 'desktop'
    })
    expect(trackMock).toHaveBeenLastCalledWith('agent_hook_install_failed', {
      agent: 'claude',
      error_message: 'EACCES',
      agent_hook_consent_rollout_v1: 'unassigned',
      agent_hook_consent_active: true,
      host_kind: 'local',
      failure_kind: 'permission',
      launch_source: 'desktop'
    })
    expect(classifyAgentHookConsentErrorReason(err)).toBe('permission')
    expect(classifyAgentHookInstallFailureKind(new SyntaxError('bad json'))).toBe('parse')
  })

  it('delivers a pre-init birth-proof observation once after init and discards it when telemetry is disabled', () => {
    startAgentHookBirthProof(
      { profileBornThisLoad: true, updateSettings: vi.fn() },
      { active: true, isServeMode: false, rootTrace: 'present' }
    )
    trackMock.mockReturnValueOnce(false)
    initializeAgentHookConsentTelemetry({ getSettings: () => ({}) }, true)
    expect(trackMock).toHaveBeenCalledTimes(1)
    expect(trackMock).toHaveBeenCalledWith('agent_hook_profile_checked', {
      agent_hook_consent_rollout_v1: 'unassigned',
      agent_hook_consent_active: false,
      host_kind: 'local',
      outcome: 'existing',
      reason: 'root_trace_present',
      duration_ms: 0
    })

    // Re-initializing does not replay a discarded observation.
    trackMock.mockReturnValue(true)
    initializeAgentHookConsentTelemetry({ getSettings: () => ({}) }, true)
    expect(trackMock).toHaveBeenCalledTimes(1)
  })

  it('reports admission_read errors only when active and stored admission is malformed or unreadable', () => {
    reportMalformedStoredAgentHookAdmission({ getSettings: () => ({ agentHookAdmission: 'bad' }) })
    expect(trackMock).not.toHaveBeenCalled()

    reportMalformedStoredAgentHookAdmission(
      { getSettings: () => ({ agentHookAdmission: { version: 2, state: 'new' } }) },
      true
    )
    reportMalformedStoredAgentHookAdmission(
      { getSettings: () => ({ agentHookAdmission: { version: 1, state: 'candidate' } }) },
      true
    )
    expect(trackMock).not.toHaveBeenCalled()

    reportMalformedStoredAgentHookAdmission(
      { getSettings: () => ({ agentHookAdmission: { version: 99, state: 'bad' } }) },
      true
    )
    expect(trackMock).toHaveBeenLastCalledWith('agent_hook_consent_error', {
      agent_hook_consent_rollout_v1: 'unassigned',
      agent_hook_consent_active: false,
      host_kind: 'local',
      stage: 'admission_read',
      reason: 'invalid_data'
    })

    reportMalformedStoredAgentHookAdmission(
      {
        getSettings: () => {
          throw Object.assign(new Error('disk err'), { code: 'EIO' })
        }
      },
      true
    )
    expect(trackMock).toHaveBeenLastCalledWith('agent_hook_consent_error', {
      agent_hook_consent_rollout_v1: 'unassigned',
      agent_hook_consent_active: false,
      host_kind: 'local',
      stage: 'admission_read',
      reason: 'io'
    })
  })
})
