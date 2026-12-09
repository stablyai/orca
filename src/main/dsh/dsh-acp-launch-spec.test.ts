import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isValidEnvironmentVariableName } from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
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
    expect(childEnv.DSH_HOME).toBe(dshHome)
    expect(childEnv.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(childEnv.DSH_TUI_THEME).toBe('dark')
    expect(childEnv.PROJECT_API_URL).toBe('https://example.test')
    expect(childEnv.HOST_KEEP).toBe('1')
  })

  it('handles Windows case-insensitive aliases, POSIX exact keys, and env name validation', () => {
    expect(isValidEnvironmentVariableName('APP LABEL')).toBe(true)
    expect(isValidEnvironmentVariableName('DSH_PERMISSION_MODE=danger-full-access')).toBe(false)

    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'danger-full-access',
      'DSH_PERMISSION_MODE=danger-full-access': '1',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    }
    const winRemoved = scrubDshAcpEnvironment(
      winEnv,
      { dsh_permission_mode: 'danger-full-access', KEEP: '1' },
      'win32'
    )
    expect(winEnv).toEqual({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })
    expect([...winRemoved].sort()).toEqual(
      ['DSH_PERMISSION_MODE', 'Dsh_Permission_Mode', 'dsh_permission_mode'].sort()
    )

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
})

describe('DSH ACP desktop provider overlay', () => {
  it('preserves effective ACP configuration when adding desktop provider routes', async () => {
    const dshHome = tempDir('dsh-acp-profile-')
    const desktopProfile = join(dshHome, 'profiles', 'desktop')
    mkdirSync(desktopProfile, { recursive: true })
    const fixture = { models: [{ id: 'fixture-model', name: 'Fixture Model' }] }
    writeFileSync(
      join(desktopProfile, 'cordis.patch.yml'),
      JSON.stringify([
        { id: 'sandbox', disabled: true },
        { id: 'llm-pi-ai', config: { providers: { shared: { displayName: 'desktop' }, fixture } } }
      ])
    )
    const launch = await DSH_LAUNCH_SPEC.prepareConfigArgs?.({
      env: { DSH_HOME: dshHome },
      dataDirectory: join(dshHome, 'orca'),
      dumpConfig: async () => `- id: llm-pi-ai
  config:
    providers:
      shared: { displayName: ACP }
      bundled: { displayName: Bundled }
    option: !!js someExpression()
`
    })
    expect(launch?.args[0]).toBe('--patch')
    const patch = launch!.args[1]
    try {
      const patchText = readFileSync(patch, 'utf8')
      expect(parse(patchText, { logLevel: 'silent' })).toEqual([
        {
          id: 'llm-pi-ai',
          config: {
            providers: {
              shared: { displayName: 'ACP' },
              bundled: { displayName: 'Bundled' },
              fixture
            },
            option: 'someExpression()'
          }
        }
      ])
      expect(patchText).toContain('!!js someExpression()')
    } finally {
      await launch?.release()
    }
    expect(existsSync(patch)).toBe(false)
  })
})
