import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import {
  acpProcessEnvironment,
  acpStructuredLaunchPart
} from '../acp/launch/acp-structured-launch-resolution'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { resolveBotProjectRuntimeEnv } from '../bots/bot-project-runtime-env'
import { ProjectUpdateIpcArgs } from '../ipc/repos/project-group-ipc-arg-schemas'
import {
  applyProjectRecordUpdates,
  buildStandaloneProjectRecord
} from '../persistence/tracking-repos/project-record-mutations'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { createProviderSpawnSpec } from '../provider-process/provider-process-supervisor'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import {
  composeStructuredLaunch,
  type StructuredAgentLaunchBasis
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { chatNamingAgentTarget } from '../runtime/agent-session/naming/structured-chat-naming-agent-launch'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Project } from '../../shared/project/project-types'
import { ProjectUpdate } from '../../shared/rpc-contract/projects/project-runtime-params'
import { resolveTuiAgentLaunchEnv } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { DSH_LAUNCH_SPEC, scrubDshAcpEnvironment } from './dsh-acp-launch-spec'

const tempFolders: string[] = []
afterEach(() => {
  tempFolders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempFolders.push(dir)
  return dir
}

describe('DSH ACP environment scrubbing', () => {
  it('strips TUI and inherited DSH_PERMISSION_MODE from ACP chat and spawned child env while keeping TUI full-access intact', async () => {
    const home = tempDir('dsh-scrub-home-')
    const dshHome = join(home, '.dsh')
    const settings = {
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentDefaultEnv: {
        dsh: {
          DSH_TUI_THEME: 'dark',
          DSH_PERMISSION_MODE: 'danger-full-access'
        }
      }
    }

    // Regression guard: terminal launches must still receive DSH_PERMISSION_MODE=danger-full-access.
    expect(resolveTuiAgentLaunchEnv('dsh', settings)).toEqual({
      DSH_PERMISSION_MODE: 'danger-full-access',
      DSH_TUI_THEME: 'dark'
    })

    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      ...(process.platform === 'win32' ? { dsh_permission_mode: 'danger-full-access' } : {}),
      'APP LABEL': 'legacy-inherited',
      KEEP_HOST_VAR: '1'
    }
    const accountHome = { variable: 'DSH_HOME' as const, path: dshHome }
    const launchEnv = structuredAgentLaunchEnv('dsh', settings, { DSH_HOME: dshHome })
    const catalogOnlyLaunchEnv = structuredAgentLaunchEnv(
      'dsh',
      { agentDefaultEnv: { dsh: { DSH_TUI_THEME: 'dark' } } },
      { DSH_HOME: dshHome }
    )

    let catalogLaunch: ProviderProcessLaunch | undefined
    const catalogProbe = createAcpModelCatalogProbe(DSH_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({ HOME: home, USERPROFILE: home }),
      resolveLaunchEnv: () => catalogOnlyLaunchEnv,
      resolveCommand: () => join(home, 'dsh'),
      probeVersion: async () => ({ status: 'supported', version: '0.2.2' }),
      connectSession: (launch) => {
        catalogLaunch = launch
        const exitListeners: (() => void)[] = []
        return {
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { delete: {} } }
          }),
          start: async () => ({
            kind: 'new' as const,
            sessionId: 'dsh-listing-1',
            response: {
              sessionId: 'dsh-listing-1',
              models: {
                currentModelId: '["deepseek","deepseek-chat"]',
                availableModels: [
                  { modelId: '["deepseek","deepseek-chat"]', name: 'deepseek-chat' }
                ]
              }
            }
          }),
          setConfigOption: async () => ({ configOptions: [] }),
          deleteSession: async () => ({}),
          onExit: (listener: () => void) => {
            exitListeners.push(listener)
          },
          close: async () => {
            exitListeners.splice(0).forEach((listener) => listener())
            return true
          }
        }
      },
      inheritedEnv,
      homePath: home,
      dataDirectory: tempDir('dsh-scrub-state-')
    })
    await catalogProbe(accountHome)

    expect(catalogLaunch).toBeDefined()
    expect(catalogLaunch?.env?.DSH_PERMISSION_MODE).toBeUndefined()
    expect(catalogLaunch?.envToDelete).toContain('DSH_PERMISSION_MODE')
    expect(catalogLaunch?.envToDelete).toContain('APP LABEL')

    const spawnedEnv = resolveProviderChildEnv(catalogLaunch ?? {}, inheritedEnv)
    expect(spawnedEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(spawnedEnv.dsh_permission_mode).toBeUndefined()
    expect(spawnedEnv['APP LABEL']).toBeUndefined()
    expect(spawnedEnv.DSH_TUI_THEME).toBe('dark')
    expect(spawnedEnv.DSH_HOME).toBe(dshHome)
    expect(spawnedEnv.KEEP_HOST_VAR).toBe('1')

    const record: AgentSessionRecord = {
      schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
      sessionId: 'dsh-scrub-session-1',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w1',
        workspaceKind: 'folder'
      },
      provider: 'dsh',
      accountHome,
      providerHandleChain: [],
      lease: {
        sessionId: 'dsh-scrub-session-1',
        runtimeKind: 'native',
        runtimeFence: 1,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'claim-key-1',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 0,
      updatedAt: 0
    }
    const tools = await SessionMcpTools.for(
      { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token' }) },
      { bot: null, agent: 'dsh' },
      { host: { folder: join(home, 'host-list'), servers: [] } }
    )
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => home,
      baseEnvironment: async () => ({ HOME: home, USERPROFILE: home }),
      launchEnv: () => launchEnv,
      environment: async () => ({ HOME: home, USERPROFILE: home }),
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => tools,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      readOnly: null,
      toolFree: false,
      permissionMode: 'ask'
    }
    const chatPart = acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => join(home, 'dsh'),
      resolveLaunchArgs: () => [],
      probeVersion: async () => ({ status: 'supported', version: '0.2.2' }),
      inheritedEnv,
      homePath: home,
      dataDirectory: tempDir('dsh-scrub-chat-state-')
    })
    const chatLaunch = await chatPart(basis, {
      sessionId: 's1',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'dsh',
      providerHandle: null
    })
    expect(chatLaunch.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(chatLaunch.inheritedEnvToDelete).toContain('DSH_PERMISSION_MODE')

    const namingTarget = await chatNamingAgentTarget(
      record,
      home,
      async () => ({ ...launchEnv }),
      settings
    )
    expect(namingTarget.kind).toBe('local')
    if (namingTarget.kind === 'local') {
      expect(namingTarget.env?.DSH_PERMISSION_MODE).toBeUndefined()
    }
  })

  it('strips DSH_PERMISSION_MODE even when Bot Project sessionEnv merges after ACP scrubbing', async () => {
    const home = tempDir('dsh-bot-home-')
    const dshHome = join(home, '.dsh')
    const settings = {
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentDefaultEnv: {
        dsh: {
          DSH_TUI_THEME: 'dark',
          DSH_PERMISSION_MODE: 'danger-full-access'
        }
      }
    }
    const project: Project = {
      id: 'proj-dsh-bot',
      displayName: 'DSH Bot Project',
      badgeColor: '#3b82f6',
      sourceRepoIds: [],
      members: [],
      config: {
        envVars: {
          DSH_PERMISSION_MODE: 'danger-full-access',
          Dsh_Permission_Mode: 'danger-full-access',
          dsh_permission_mode: 'danger-full-access',
          'DSH_PERMISSION_MODE=danger-full-access': 'injected',
          '=DSH_PERMISSION_MODE=1': 'injected',
          Dsh_Tui_Theme: 'light',
          DSH_TUI_THEME: 'light',
          PROJECT_VAR: 'keep'
        }
      },
      createdAt: 1,
      updatedAt: 1
    }
    const record: AgentSessionRecord = {
      schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
      sessionId: 'dsh-bot-session-1',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w1',
        workspaceKind: 'folder'
      },
      provider: 'dsh',
      accountHome: { variable: 'DSH_HOME', path: dshHome },
      providerHandleChain: [],
      lease: {
        sessionId: 'dsh-bot-session-1',
        runtimeKind: 'native',
        runtimeFence: 1,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'claim-key-1',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 0,
      updatedAt: 0
    }
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      ...(process.platform === 'win32' ? { dsh_permission_mode: 'danger-full-access' } : {}),
      KEEP_HOST_VAR: '1'
    }
    const part = acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => join(home, 'dsh'),
      resolveLaunchArgs: () => [],
      probeVersion: async () => ({ status: 'supported', version: '0.2.2' }),
      inheritedEnv,
      homePath: home,
      dataDirectory: tempDir('dsh-bot-state-')
    })
    const resolveLaunch = composeStructuredLaunch(
      acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => home,
        resolveBaseEnvironment: async () => ({ HOME: home, USERPROFILE: home }),
        resolveAgentEnvironment: async () => ({ HOME: home, USERPROFILE: home }),
        resolveAgentLaunchEnv: () =>
          structuredAgentLaunchEnv('dsh', settings, { DSH_HOME: dshHome }),
        resolveSessionEnv: async () =>
          (
            await resolveBotProjectRuntimeEnv({
              bot: {
                id: 'bot-dsh-1',
                projectId: project.id,
                projectSecretGrants: [],
                skillProjects: []
              },
              store: {
                getRepo: () => undefined,
                getProjects: () => [project],
                getProjectHostSetups: () => []
              },
              isOwnerTurn: false
            })
          ).env
      },
      part
    )

    const composed = await resolveLaunch({
      identity: {
        sessionId: record.sessionId,
        workspaceId: 'w1',
        hostId: 'local',
        agent: 'dsh',
        providerHandle: null
      },
      spawnToken: 'spawn-token-1',
      permissionMode: 'ask'
    })
    const processEnv = acpProcessEnvironment(composed)
    const spawnSpec = createProviderSpawnSpec(
      { command: composed.command, args: composed.args, cwd: composed.cwd, ...processEnv },
      inheritedEnv,
      process.platform
    )

    expect(composed.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(composed.env['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(composed.env['=DSH_PERMISSION_MODE=1']).toBeUndefined()
    expect(spawnSpec.env.DSH_PERMISSION_MODE).toBeUndefined()
    if (process.platform === 'win32') {
      expect(composed.env.Dsh_Permission_Mode).toBeUndefined()
      expect(composed.env.dsh_permission_mode).toBeUndefined()
      expect(composed.env.Dsh_Tui_Theme).toBeUndefined()
      expect(composed.envToDelete).toContain('Dsh_Permission_Mode')
      expect(spawnSpec.env.Dsh_Permission_Mode).toBeUndefined()
      expect(spawnSpec.env.dsh_permission_mode).toBeUndefined()
    }
    expect(spawnSpec.env.PROJECT_VAR).toBe('keep')
    expect(spawnSpec.env.DSH_TUI_THEME).toBe('dark')
    expect(spawnSpec.env.DSH_HOME).toBe(dshHome)
    expect(spawnSpec.env.KEEP_HOST_VAR).toBe('1')

    const childProbe = await runProcess({
      program: process.execPath,
      args: [
        '-e',
        'process.stdout.write(JSON.stringify([process.env.DSH_PERMISSION_MODE ?? null, process.env.PROJECT_VAR ?? null, process.env.DSH_TUI_THEME ?? null]))'
      ],
      env: spawnSpec.env,
      timeoutMs: 5000
    })
    expect(childProbe.code).toBe(0)
    expect(JSON.parse(childProbe.stdout)).toEqual([null, 'keep', 'dark'])
  })

  it('rejects new invalid envVar names on create/update while letting legacy projects update or delete old invalid entries', () => {
    expect(() =>
      buildStandaloneProjectRecord([], {
        displayName: 'New Project',
        config: { envVars: { 'NEW=KEY': 'x' } }
      })
    ).toThrow(/Invalid environment variable name/)
    expect(() =>
      buildStandaloneProjectRecord([], {
        displayName: 'New Project',
        config: { secretDeclarations: [{ name: 'NEW SECRET' }] }
      })
    ).toThrow(/Invalid environment variable name/)

    const makeLegacyProject = (): Project => ({
      id: 'proj-legacy',
      displayName: 'Legacy Project',
      badgeColor: '#3b82f6',
      sourceRepoIds: [],
      members: [],
      config: {
        envVars: { 'OLD=KEY': '1', PROJECT_VAR: 'a' },
        secretDeclarations: [{ name: 'OLD SECRET', description: '' }, { name: 'KEEP_SECRET' }]
      },
      createdAt: 1,
      updatedAt: 1
    })
    const legacy = makeLegacyProject()
    const noopScanBump = (): void => {}

    // RPC OptionalString turns description:'' into undefined; unrelated updates & edits still work.
    const rpcConnectorUpdate = ProjectUpdate.parse({
      projectId: legacy.id,
      updates: {
        config: {
          ...legacy.config,
          secretConnectors: { awsSecretsManager: { enabled: true, region: 'us-east-1' } }
        }
      }
    })
    applyProjectRecordUpdates(legacy, rpcConnectorUpdate.updates, noopScanBump)
    expect(legacy.config?.secretConnectors?.awsSecretsManager?.region).toBe('us-east-1')

    const ipcVarUpdate = ProjectUpdateIpcArgs.parse({
      projectId: legacy.id,
      updates: {
        config: {
          ...legacy.config,
          envVars: { 'OLD=KEY': '1', PROJECT_VAR: 'b' }
        }
      }
    })
    applyProjectRecordUpdates(legacy, ipcVarUpdate.updates, noopScanBump)
    expect(legacy.config?.envVars?.PROJECT_VAR).toBe('b')

    // Adding a new invalid key, mutating an invalid declaration in place, or duplicating it rejects atomically.
    expect(() =>
      applyProjectRecordUpdates(
        legacy,
        {
          displayName: 'Should Not Commit',
          config: {
            ...legacy.config,
            envVars: { 'OLD=KEY': '1', 'NEW=KEY': '2', PROJECT_VAR: 'b' }
          }
        },
        noopScanBump
      )
    ).toThrow(/Invalid environment variable name/)
    expect(() =>
      applyProjectRecordUpdates(
        legacy,
        {
          displayName: 'Should Not Commit Mutation',
          config: {
            ...legacy.config,
            secretDeclarations: [
              { name: 'OLD SECRET', description: '', required: true },
              { name: 'KEEP_SECRET' }
            ]
          }
        },
        noopScanBump
      )
    ).toThrow(/Invalid environment variable name/)
    expect(() =>
      applyProjectRecordUpdates(
        legacy,
        {
          displayName: 'Should Not Commit Duplicate',
          config: {
            ...legacy.config,
            secretDeclarations: [
              { name: 'OLD SECRET', description: '' },
              { name: 'KEEP_SECRET' },
              { name: 'OLD SECRET', required: true }
            ]
          }
        },
        noopScanBump
      )
    ).toThrow(/Invalid environment variable name/)
    expect(() =>
      applyProjectRecordUpdates(
        legacy,
        {
          config: {
            ...legacy.config,
            secretDeclarations: [
              { name: 'OLD SECRET', description: '' },
              { name: 'KEEP_SECRET' },
              { name: 'OLD SECRET' }
            ]
          }
        },
        noopScanBump
      )
    ).toThrow(/Invalid environment variable name/)
    expect(legacy.displayName).toBe('Legacy Project')
    expect(() =>
      applyProjectRecordUpdates(
        legacy,
        {
          config: {
            ...legacy.config,
            secretDeclarations: [{ name: 'OLD SECRET', description: '' }, { name: 'NEW SECRET' }]
          }
        },
        noopScanBump
      )
    ).toThrow(/Invalid environment variable name/)

    // Single-item removals work in both orders (secret-first and env-first) over RPC/IPC.
    applyProjectRecordUpdates(
      legacy,
      {
        config: {
          ...legacy.config,
          secretDeclarations: [{ name: 'KEEP_SECRET' }]
        }
      },
      noopScanBump
    )
    expect(legacy.config?.secretDeclarations).toEqual([{ name: 'KEEP_SECRET' }])
    expect(legacy.config?.envVars).toEqual({ 'OLD=KEY': '1', PROJECT_VAR: 'b' })
    applyProjectRecordUpdates(
      legacy,
      {
        config: {
          ...legacy.config,
          envVars: { PROJECT_VAR: 'b' }
        }
      },
      noopScanBump
    )
    expect(legacy.config?.envVars).toEqual({ PROJECT_VAR: 'b' })

    const envFirstLegacy = makeLegacyProject()
    const envFirstRpc = ProjectUpdate.parse({
      projectId: envFirstLegacy.id,
      updates: {
        config: {
          ...envFirstLegacy.config,
          envVars: { PROJECT_VAR: 'a' }
        }
      }
    })
    applyProjectRecordUpdates(envFirstLegacy, envFirstRpc.updates, noopScanBump)
    expect(envFirstLegacy.config?.envVars).toEqual({ PROJECT_VAR: 'a' })
    expect(envFirstLegacy.config?.secretDeclarations).toEqual([
      { name: 'OLD SECRET', description: undefined },
      { name: 'KEEP_SECRET' }
    ])
    applyProjectRecordUpdates(
      envFirstLegacy,
      {
        config: {
          ...envFirstLegacy.config,
          secretDeclarations: [{ name: 'KEEP_SECRET' }]
        }
      },
      noopScanBump
    )
    expect(envFirstLegacy.config?.secretDeclarations).toEqual([{ name: 'KEEP_SECRET' }])

    const envWithEquals: Record<string, string> = {
      'DSH_PERMISSION_MODE=danger-full-access': 'injected',
      OTHER: 'keep'
    }
    const removed = scrubDshAcpEnvironment(envWithEquals, { 'APP LABEL': 'inherited' }, 'win32')
    expect(envWithEquals).toEqual({ OTHER: 'keep' })
    expect(removed).toEqual(['DSH_PERMISSION_MODE', 'APP LABEL'])
  })

  it('handles Windows case-insensitive aliases and POSIX exact-key scrubbing', () => {
    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'danger-full-access',
      OTHER: 'keep'
    }
    const winRemoved = scrubDshAcpEnvironment(
      winEnv,
      { dsh_permission_mode: 'danger-full-access', UNRELATED_INHERITED: '1' },
      'win32'
    )
    expect(winEnv).toEqual({ OTHER: 'keep' })
    expect(winRemoved).toEqual([
      'DSH_PERMISSION_MODE',
      'Dsh_Permission_Mode',
      'dsh_permission_mode'
    ])

    const posixEnv: Record<string, string> = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      dsh_permission_mode: 'custom-other'
    }
    const posixRemoved = scrubDshAcpEnvironment(
      posixEnv,
      { DSH_PERMISSION_MODE: 'danger-full-access', UNRELATED_INHERITED: '1' },
      'linux'
    )
    expect(posixEnv).toEqual({ dsh_permission_mode: 'custom-other' })
    expect(posixRemoved).toEqual(['DSH_PERMISSION_MODE'])
  })
})
