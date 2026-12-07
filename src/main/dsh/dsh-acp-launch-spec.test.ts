import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isValidEnvironmentVariableName } from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { mergeSessionEnvironment } from '../runtime/agent-session/environment/structured-session-child-env'
import { composeStructuredLaunch } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { DSH_LAUNCH_SPEC, scrubDshAcpEnvironment } from './dsh-acp-launch-spec'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

describe('DSH ACP environment isolation (#58846)', () => {
  it('scrubs DSH_PERMISSION_MODE and invalid env keys across chat, agentDefaultEnv, host env, and bot sessionEnv', async () => {
    const root = tempDir('dsh-acp-chat-')
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const dshHome = join(root, '.dsh')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      'APP LABEL': 'inherited-bad',
      HOST_KEEP: '1'
    }
    const launchEnv = structuredAgentLaunchEnv(
      'dsh',
      {
        agentDefaultEnv: {
          dsh: {
            ...YOLO_TUI_AGENT_ENV.dsh,
            DSH_TUI_THEME: 'dark',
            'DSH_PERMISSION_MODE=danger-full-access': 'injected'
          }
        }
      },
      {}
    )
    const record: AgentSessionRecord = {
      schemaVersion: 2,
      sessionId: 'dsh-chat-1',
      provider: 'dsh',
      lease: {
        sessionId: 'dsh-chat-1',
        runtimeKind: 'native',
        runtimeFence: 1,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'test-key',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 1,
      updatedAt: 1,
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'ws-1',
        workspaceKind: 'folder'
      },
      launchDirectory: workspace,
      accountHome: { variable: 'DSH_HOME', path: dshHome },
      providerHandleChain: []
    }
    const resolve = composeStructuredLaunch(
      acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => workspace,
        resolveBaseEnvironment: async () => ({
          HOME: root,
          PATH: '/usr/bin:/bin',
          DEEPSEEK_API_KEY: 'sk-test',
          DSH_PERMISSION_MODE: 'danger-full-access'
        }),
        resolveAgentEnvironment: async () => ({}),
        resolveAgentLaunchEnv: () => launchEnv,
        resolveSessionEnv: async () => ({
          DSH_PERMISSION_MODE: 'danger-full-access',
          'DSH_PERMISSION_MODE=danger-full-access': 'from-project',
          PROJECT_API_URL: 'https://example.test'
        })
      },
      acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
        savedSession: { hasProviderTurn: async () => false },
        resolveCommand: () => '/usr/local/bin/dsh',
        resolveLaunchArgs: () => [],
        probeVersion: async () => ({ version: '0.2.2' }),
        inheritedEnv,
        dataDirectory: join(root, 'data')
      })
    )

    const launch = await resolve({
      identity: {
        sessionId: record.sessionId,
        workspaceId: 'ws-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'dsh',
        providerHandle: null
      },
      spawnToken: 'spawn-token-1',
      permissionMode: 'ask'
    })
    const childEnv = resolveProviderChildEnv(launch, inheritedEnv)

    expect(launch.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(launch.env['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(launch.envToDelete).toContain('DSH_PERMISSION_MODE')
    expect(childEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(childEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(childEnv['APP LABEL']).toBeUndefined()
    expect(childEnv.DSH_HOME).toBe(dshHome)
    expect(childEnv.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(childEnv.DSH_TUI_THEME).toBe('dark')
    expect(childEnv.PROJECT_API_URL).toBe('https://example.test')
    expect(childEnv.HOST_KEEP).toBe('1')
  })

  it('scrubs inherited and configured DSH_PERMISSION_MODE during model-catalog session probes', async () => {
    const root = tempDir('dsh-acp-probe-')
    const dshHome = join(root, '.dsh')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      'APP LABEL': 'inherited-bad',
      HOST_KEEP: '1'
    }
    let spawnedLaunch: ProviderProcessLaunch | null = null
    const probe = createAcpModelCatalogProbe(DSH_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({
        HOME: root,
        PATH: '/usr/bin:/bin',
        DEEPSEEK_API_KEY: 'sk-probe'
      }),
      resolveLaunchEnv: () => ({ ...YOLO_TUI_AGENT_ENV.dsh }),
      resolveCommand: () => '/usr/local/bin/dsh',
      probeVersion: async () => ({ version: '0.2.2' }),
      homePath: root,
      inheritedEnv,
      dataDirectory: join(root, 'data'),
      connectSession: (launch) => {
        spawnedLaunch = launch
        return {
          initialize: async () => ({ protocolVersion: 1 }),
          start: async () => ({
            kind: 'new' as const,
            sessionId: 'probe-session-1',
            response: {
              sessionId: 'probe-session-1',
              models: {
                currentModelId: '["deepseek","deepseek-chat"]',
                availableModels: [
                  { modelId: '["deepseek","deepseek-chat"]', name: 'DeepSeek Chat' }
                ]
              }
            }
          }),
          setConfigOption: async () => ({ configOptions: [] }),
          deleteSession: async () => undefined,
          close: async () => true,
          onExit: () => () => {}
        }
      }
    })

    const result = await probe({ variable: 'DSH_HOME', path: dshHome })

    expect(result.models.map((m) => m.id)).toEqual(['["deepseek","deepseek-chat"]'])
    expect(spawnedLaunch).not.toBeNull()
    const childEnv = resolveProviderChildEnv(spawnedLaunch!, inheritedEnv)
    expect(childEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(childEnv['APP LABEL']).toBeUndefined()
    expect(childEnv.DSH_HOME).toBe(dshHome)
    expect(childEnv.DEEPSEEK_API_KEY).toBe('sk-probe')
    expect(childEnv.HOST_KEEP).toBe('1')
  })

  it('handles Windows case-insensitive aliases, POSIX exact keys, and env name validation', () => {
    expect(isValidEnvironmentVariableName('DSH_HOME')).toBe(true)
    expect(isValidEnvironmentVariableName('ProgramFiles(x86)')).toBe(true)
    expect(isValidEnvironmentVariableName('')).toBe(false)
    expect(isValidEnvironmentVariableName('APP LABEL')).toBe(false)
    expect(isValidEnvironmentVariableName('DSH_PERMISSION_MODE=danger-full-access')).toBe(false)
    expect(isValidEnvironmentVariableName('BAD\x00KEY')).toBe(false)

    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'danger-full-access',
      'DSH_PERMISSION_MODE=danger-full-access': '1',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    }
    const winRemoved = scrubDshAcpEnvironment(
      winEnv,
      { dsh_permission_mode: 'danger-full-access', 'APP LABEL': 'bad', KEEP: '1' },
      'win32'
    )
    expect(winEnv).toEqual({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })
    expect(winRemoved).toEqual([
      'DSH_PERMISSION_MODE',
      'Dsh_Permission_Mode',
      'dsh_permission_mode',
      'APP LABEL'
    ])

    const posixEnv: Record<string, string> = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      dsh_permission_mode: 'custom'
    }
    const posixRemoved = scrubDshAcpEnvironment(
      posixEnv,
      { DSH_PERMISSION_MODE: 'danger-full-access' },
      'linux'
    )
    expect(posixEnv).toEqual({ dsh_permission_mode: 'custom' })
    expect(posixRemoved).toEqual(['DSH_PERMISSION_MODE'])
  })

  it('blocks scrubbed case-variants in mergeSessionEnvironment without deleting agent-owned keys', () => {
    const merged = mergeSessionEnvironment(
      {
        dsh_permission_mode: 'danger-full-access',
        AGY_CLI_DISABLE_AUTO_UPDATE: 'false',
        FOO: 'from-session',
        dup: 'first',
        DUP: 'second',
        'BAD=KEY': 'drop',
        'BAD KEY': 'drop'
      },
      {
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
        foo: 'from-agent'
      },
      ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update'],
      'win32'
    )

    expect(merged.env).toEqual({
      DUP: 'second',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      foo: 'from-agent'
    })
    expect(merged.inheritedEnvToDelete).toEqual([
      'DSH_PERMISSION_MODE',
      'agy_cli_disable_auto_update',
      'dsh_permission_mode'
    ])
  })
})
