import { describe, expect, it } from 'vitest'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings
} from '../../../../shared/agent-launch/choices/agent-launch-settings'
import { AgentLaunchSettingsMutation } from '../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import { agentLaunchSettingsRollbackUpdates } from './agent-launch-settings-rollback'

describe('external agent server settings', () => {
  it('seeds only absent fields, preserves explicit choices, and restores absence on rollback', () => {
    const endpoint = 'https://opencode.internal/api-prefix'
    const before = { codexExternalAppServerSocket: null }
    const mutation = AgentLaunchSettingsMutation.parse({
      type: 'seed-external-agent-servers',
      codexExternalAppServerSocket: 'unix://',
      openCodeExternalServerUrl: endpoint
    })
    const updates = agentLaunchSettingsMutationUpdates(before, mutation, 'linux')
    expect(updates).toEqual({ openCodeExternalServerUrl: endpoint })

    const applied = { ...before, ...updates }
    const projected = projectAgentLaunchSettings(applied, 'linux')
    expect(projected.codexExternalAppServerSocket).toBe(null)
    expect(projected.openCodeExternalServerUrl).toBe(endpoint)
    expect(agentLaunchSettingsMutationUpdates(applied, mutation, 'linux')).toEqual({})

    const rolledBack = agentLaunchSettingsRollbackUpdates(before, applied, applied, updates)
    expect(rolledBack).toStrictEqual({ openCodeExternalServerUrl: undefined })
    expect(
      agentLaunchSettingsMutationUpdates({ ...applied, ...rolledBack }, mutation, 'linux')
    ).toEqual(updates)
    expect(
      agentLaunchSettingsRollbackUpdates(
        before,
        applied,
        { ...applied, openCodeExternalServerUrl: null },
        updates
      )
    ).toEqual({})
  })

  it('moves a managed OpenCode endpoint only when the previous URL matches', () => {
    const previous = 'http://127.0.0.1:4096'
    const next = 'http://127.0.0.1:5000'
    const mutation = AgentLaunchSettingsMutation.parse({
      type: 'seed-external-agent-servers',
      openCodeExternalServerUrl: next,
      previousOpenCodeExternalServerUrl: previous
    })
    expect(
      agentLaunchSettingsMutationUpdates(
        { openCodeExternalServerUrl: previous },
        mutation,
        'darwin'
      )
    ).toEqual({ openCodeExternalServerUrl: next })
    expect(
      agentLaunchSettingsMutationUpdates({ openCodeExternalServerUrl: null }, mutation, 'darwin')
    ).toEqual({})
    expect(
      agentLaunchSettingsMutationUpdates(
        { openCodeExternalServerUrl: 'http://127.0.0.1:4200' },
        mutation,
        'darwin'
      )
    ).toEqual({})
  })

  it.each([
    ['codex-external-app-server', 'unix://'],
    ['codex-external-app-server', 'unix:///var/run/Codex Runner/codex.sock'],
    ['codex-external-app-server', 'unix:///C:/Users/Orca/codex.sock'],
    ['opencode-external-server', 'http://[::1]:4096'],
    ['opencode-external-server', 'https://opencode.internal/base'],
    ['opencode-external-server', null]
  ])('accepts supported endpoint values for %s', (type, value) => {
    expect(AgentLaunchSettingsMutation.parse({ type, value })).toEqual({ type, value })
  })

  it.each([
    ['codex-external-app-server', 'unix://relative'],
    ['codex-external-app-server', 'ws://127.0.0.1:4500'],
    ['codex-external-app-server', 'unix:///path\0/codex.sock'],
    ['opencode-external-server', 'http://user:password@127.0.0.1:4096'],
    ['opencode-external-server', 'http://127.0.0.1:4096/?token=password'],
    ['opencode-external-server', 'http://127.0.0.1:4096/#password'],
    ['opencode-external-server', 'https:///127.0.0.1:4096'],
    ['opencode-external-server', 'file:///tmp/socket']
  ])('rejects malformed or credential-bearing endpoint values for %s', (type, value) => {
    expect(AgentLaunchSettingsMutation.safeParse({ type, value }).success).toBe(false)
  })
})
