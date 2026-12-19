import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  isValidEnvironmentVariableName,
  overlayLaunchEnvironment
} from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { acpLaunchPermission } from '../acp/launch/acp-launch-permission-modes'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { applyAcpPermissionModeWithDeferral } from '../acp/options/acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from '../acp/options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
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

describe('DSH full-access permission mode (#73094)', () => {
  it('sets DSH_PERMISSION_MODE=danger-full-access only for full-access launches and scrubs it otherwise', async () => {
    const root = tempDir('dsh-acp-full-access-')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'workspace-write',
      HOST_KEEP: '1'
    }
    const fullLaunch = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-full-1',
      permissionMode: 'full-access',
      baseEnv: { DSH_PERMISSION_MODE: 'workspace-write' },
      sessionEnv: {
        DSH_PERMISSION_MODE: 'workspace-write',
        'DSH_PERMISSION_MODE=danger-full-access': 'injected'
      }
    })
    const fullChildEnv = resolveProviderChildEnv(fullLaunch, inheritedEnv)
    expect(fullLaunch.fullAccess).toBe(true)
    expect(fullLaunch.env.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(fullLaunch.envToDelete).not.toContain('DSH_PERMISSION_MODE')
    expect(fullChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(fullChildEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(fullChildEnv.HOST_KEEP).toBe('1')

    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'workspace-write',
      KEEP: '1'
    }
    const winInherited: NodeJS.ProcessEnv = {
      dsh_permission_mode: 'workspace-write',
      DSH_PERMISSION_MODE: 'workspace-write'
    }
    const winRemoved = scrubDshAcpEnvironment(winEnv, winInherited, 'win32')
    const winOverlaid = overlayLaunchEnvironment(
      { env: winEnv, envToDelete: winRemoved },
      'win32',
      DSH_LAUNCH_SPEC.fullAccessEnv
    )
    const winChildEnv = resolveProviderChildEnv(winOverlaid, winInherited)
    expect(winOverlaid.env.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(winOverlaid.envToDelete).not.toContain('DSH_PERMISSION_MODE')
    expect(winOverlaid.envToDelete).toContain('Dsh_Permission_Mode')
    expect(winOverlaid.envToDelete).toContain('dsh_permission_mode')
    expect(winChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(winChildEnv.Dsh_Permission_Mode).toBeUndefined()
    expect(winChildEnv.dsh_permission_mode).toBeUndefined()

    const dangerInherited: NodeJS.ProcessEnv = { DSH_PERMISSION_MODE: 'danger-full-access' }
    const readOnlyModes: readonly ReadOnlySessionMode[] = ['look-around', 'reply-only']
    for (const readOnly of readOnlyModes) {
      const roLaunch = await resolveDshLaunch({
        root,
        inheritedEnv: dangerInherited,
        sessionId: `dsh-ro-${readOnly}`,
        permissionMode: 'full-access',
        baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        sessionEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        readOnly
      })
      expect(roLaunch.fullAccess).toBe(false)
      expect(roLaunch.env.DSH_PERMISSION_MODE).toBeUndefined()
      expect(roLaunch.envToDelete).toContain('DSH_PERMISSION_MODE')
      expect(resolveProviderChildEnv(roLaunch, dangerInherited).DSH_PERMISSION_MODE).toBeUndefined()
      await roLaunch.release?.()
    }

    const restrictedModes: readonly AgentChatPermissionChoice[] = ['ask', 'accept-edits', 'own']
    for (const mode of restrictedModes) {
      const restricted = await resolveDshLaunch({
        root,
        inheritedEnv: dangerInherited,
        sessionId: `dsh-mode-${mode}`,
        permissionMode: mode,
        baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        sessionEnv: { DSH_PERMISSION_MODE: 'danger-full-access' }
      })
      expect(restricted.fullAccess).toBe(false)
      expect(restricted.env.DSH_PERMISSION_MODE).toBeUndefined()
      expect(restricted.envToDelete).toContain('DSH_PERMISSION_MODE')
      expect(
        resolveProviderChildEnv(restricted, dangerInherited).DSH_PERMISSION_MODE
      ).toBeUndefined()
    }
  })

  it('requires a restart when switching DSH between ask and full-access', async () => {
    const keptConnection: LivePermissionSession['connection'] = {
      kept: { agentExited: false },
      setConfigOption: async () => ({ configOptions: [] })
    }
    const askPerm = acpLaunchPermission(DSH_LAUNCH_SPEC, false, 'ask')
    expect(askPerm.launchArgsGrantFullAccess).toBe(false)
    const askSession: LivePermissionSession = {
      spec: DSH_LAUNCH_SPEC,
      connection: keptConnection,
      options: new AcpStructuredOptions(DSH_LAUNCH_SPEC.dialect),
      ...askPerm
    }
    expect(acpModeTakesLive(askSession, 'full-access')).toBe(false)
    await expect(
      applyAcpPermissionModeWithDeferral(askSession, 'full-access', { timeoutMs: 1_000 })
    ).rejects.toThrow(/requires a restart/)
    expect(acpRunningPermission(askSession)).toBe('ask')

    const fullPerm = acpLaunchPermission(DSH_LAUNCH_SPEC, true, 'full-access')
    expect(fullPerm.launchArgsGrantFullAccess).toBe(true)
    const fullSession: LivePermissionSession = {
      spec: DSH_LAUNCH_SPEC,
      connection: keptConnection,
      options: new AcpStructuredOptions(DSH_LAUNCH_SPEC.dialect),
      ...fullPerm
    }
    expect(acpModeTakesLive(fullSession, 'ask')).toBe(false)
    await expect(
      applyAcpPermissionModeWithDeferral(fullSession, 'ask', { timeoutMs: 1_000 })
    ).resolves.toBeUndefined()
    expect(acpRunningPermission(fullSession)).toBe('full-access')
    await expect(
      applyAcpPermissionModeWithDeferral(fullSession, 'full-access', { timeoutMs: 1_000 })
    ).resolves.toBeUndefined()
    expect(acpRunningPermission(fullSession)).toBe('full-access')
  })
})

function resolveDshLaunch(input: {
  root: string
  inheritedEnv: NodeJS.ProcessEnv
  sessionId: string
  permissionMode?: AgentChatPermissionChoice
  baseEnv?: Record<string, string>
  launchEnv?: Record<string, string>
  sessionEnv?: Record<string, string>
  readOnly?: ReadOnlySessionMode
}) {
  const {
    root,
    inheritedEnv,
    sessionId,
    permissionMode = 'ask',
    baseEnv,
    launchEnv,
    sessionEnv,
    readOnly
  } = input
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
    permissionMode
  })
}
