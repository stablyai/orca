import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isValidEnvironmentVariableName } from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import {
  acpListingNeedsChatFolder,
  acpListsCommandsAtRest
} from '../acp/discovery/acp-model-discovery-policy'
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
    const launch = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-chat-1',
      baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
      launchEnv,
      sessionEnv: {
        DSH_PERMISSION_MODE: 'danger-full-access',
        'DSH_PERMISSION_MODE=danger-full-access': 'from-project',
        PROJECT_API_URL: 'https://example.test'
      }
    })
    const childEnv = resolveProviderChildEnv(launch, inheritedEnv)

    expect(launch.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(launch.env['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(launch.envToDelete).toContain('DSH_PERMISSION_MODE')
    expect(childEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(childEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(childEnv.DSH_HOME).toBe(join(root, '.dsh'))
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

describe('DSH tool-free session store (#67933)', () => {
  it('keeps a tool-free run out of the shared session store and leaves a chat in it', async () => {
    const root = tempDir('dsh-acp-sessions-')
    const dshHome = join(root, '.dsh')
    const inheritedEnv: NodeJS.ProcessEnv = { HOST_KEEP: '1' }
    const tidy = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-tidy-1',
      readOnly: 'reply-only'
    })
    if (!tidy.toolFree) {
      throw new Error('tool-free launch has no run folder')
    }
    const runFolder = tidy.toolFree.cwd
    const patchPath = join(runFolder, 'session-persistence.patch.json')
    expect(tidy.args).toEqual(['--profile', 'acp', '--patch', patchPath])
    expect(JSON.parse(readFileSync(patchPath, 'utf8'))).toEqual([
      { id: 'session-persistence-jsonl', config: { root: join(runFolder, 'sessions') } },
      { id: 'session-query-sqlite', disabled: true }
    ])
    expect(statSync(join(runFolder, 'sessions')).isDirectory()).toBe(true)
    expect(resolveProviderChildEnv(tidy, inheritedEnv).DSH_HOME).toBe(dshHome)
    await tidy.release?.()

    const chat = await resolveDshLaunch({ root, inheritedEnv, sessionId: 'dsh-chat-2' })
    expect(chat.args).toEqual(['--profile', 'acp'])
    expect(chat.toolFree).toBeUndefined()
    expect(resolveProviderChildEnv(chat, inheritedEnv).DSH_HOME).toBe(dshHome)
  })
})

describe('DSH ACP model discovery (#72817)', () => {
  it('spawns workspace model listings in the chat workspace without enabling at-rest slash command discovery', async () => {
    const root = tempDir('dsh-acp-discovery-')
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    const dataDirectory = join(root, 'data')
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    expect(acpListingNeedsChatFolder(DSH_LAUNCH_SPEC.modelDiscovery)).toBe(true)
    expect(acpListsCommandsAtRest(DSH_LAUNCH_SPEC.modelDiscovery)).toBe(false)

    const observed: { launchCwd: string | undefined; sessionCwd: string }[] = []
    const probe = createAcpModelCatalogProbe(DSH_LAUNCH_SPEC, {
      dataDirectory,
      homePath: home,
      resolveEnvironment: async () => ({ PATH: '/usr/bin:/bin', HOME: home }),
      resolveCommand: () => '/usr/local/bin/dsh',
      probeVersion: async () => ({ version: '0.3.0-rc.4' }),
      connectSession: (launch) => ({
        initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }),
        start: async ({ cwd }) => {
          observed.push({ launchCwd: launch.cwd, sessionCwd: cwd })
          return {
            kind: 'new' as const,
            sessionId: 'dsh-list-1',
            response: {
              sessionId: 'dsh-list-1',
              configOptions: [
                {
                  id: 'model',
                  name: 'Model',
                  category: 'model' as const,
                  type: 'select' as const,
                  currentValue: '["deepseek-official","deepseek-v4-flash"]',
                  options: [
                    {
                      value: '["deepseek-official","deepseek-v4-flash"]',
                      name: 'DeepSeek V4 Flash'
                    }
                  ]
                }
              ]
            }
          }
        },
        setConfigOption: async () => ({ configOptions: [] }),
        deleteSession: async () => ({}),
        close: async () => true,
        onExit: (handler) => handler()
      })
    })

    const accountHome = { variable: 'DSH_HOME', path: join(root, '.dsh') } as const
    await probe(accountHome, { workspacePath: workspace })
    await probe(accountHome, { workspacePath: '' })

    expect(observed[0]).toEqual({ launchCwd: workspace, sessionCwd: workspace })
    expect(observed[1]?.launchCwd).toBe(home)
    expect(observed[1]?.sessionCwd).not.toBe(workspace)
  })
})

function resolveDshLaunch(input: {
  root: string
  inheritedEnv: NodeJS.ProcessEnv
  sessionId: string
  baseEnv?: Record<string, string>
  launchEnv?: Record<string, string>
  sessionEnv?: Record<string, string>
  readOnly?: ReadOnlySessionMode
}) {
  const { root, inheritedEnv, sessionId, baseEnv, launchEnv, sessionEnv, readOnly } = input
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const record: AgentSessionRecord = {
    schemaVersion: 2,
    sessionId,
    provider: 'dsh',
    lease: {
      sessionId,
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
    accountHome: { variable: 'DSH_HOME', path: join(root, '.dsh') },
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
        ...baseEnv
      }),
      resolveAgentEnvironment: async () => ({}),
      resolveAgentLaunchEnv: () => launchEnv ?? {},
      ...(sessionEnv ? { resolveSessionEnv: async () => sessionEnv } : {}),
      ...(readOnly ? { readOnlySession: () => readOnly } : {})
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
  return resolve({
    identity: {
      sessionId,
      workspaceId: 'ws-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'dsh',
      providerHandle: null
    },
    spawnToken: `spawn-${sessionId}`,
    permissionMode: 'ask'
  })
}
