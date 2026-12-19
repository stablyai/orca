import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isValidEnvironmentVariableName } from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { COPILOT_LAUNCH_SPEC } from '../copilot/copilot-acp-launch-spec'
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

describe('DSH configurable --profile and --patch launch args (#57788)', () => {
  it('replaces the default acp profile without duplicating --profile and keeps tool-free runs isolated', async () => {
    const root = tempDir('dsh-acp-profile-args-')
    const inheritedEnv: NodeJS.ProcessEnv = {}

    const customProfileChat = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-custom-1',
      launchArgs: ['--profile', 'web', '--patch', './acp-overlay.yml']
    })
    // Global relative --patch paths resolve against user home so chats and account-wide probes agree.
    expect(customProfileChat.args).toEqual([
      '--profile',
      'web',
      '--patch',
      join(root, 'acp-overlay.yml')
    ])

    const patchOnlyChat = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-patch-only-1',
      launchArgs: ['--patch', '~/providers.yml']
    })
    expect(patchOnlyChat.args).toEqual(['--profile', 'acp', '--patch', join(root, 'providers.yml')])

    const toolFree = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-tool-free-1',
      readOnly: 'reply-only',
      launchArgs: ['--profile', 'web', '--patch', './acp-overlay.yml']
    })
    expect(toolFree.args[0]).toBe('--profile')
    expect(toolFree.args[1]).toBe('acp')
    expect(toolFree.args[2]).toBe('--patch')
    expect(toolFree.args).toHaveLength(4)
    await toolFree.release?.()
  })

  it('forwards --profile/--patch to model catalog probes and invalidates inputStamp on overlay edits', async () => {
    const root = tempDir('dsh-acp-probe-args-')
    const dshHome = join(root, '.dsh')
    const profilePatch = join(dshHome, 'profiles', 'custom-acp', 'cordis.patch.yml')
    const extraPatch = join(root, 'providers.yml')
    mkdirSync(join(dshHome, 'profiles', 'custom-acp'), { recursive: true })
    writeFileSync(profilePatch, '[]\n')
    writeFileSync(extraPatch, '[]\n')

    const seenLaunchArgs: string[][] = []
    const probe = createAcpModelCatalogProbe(DSH_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({ HOME: root, PATH: '/usr/bin:/bin' }),
      resolveCommand: () => '/usr/local/bin/dsh',
      resolveLaunchArgs: () => ['--profile', 'custom-acp', '--patch', './providers.yml'],
      probeVersion: async () => ({ version: '0.2.2' }),
      homePath: root,
      dataDirectory: join(root, 'data'),
      connectSession: (launch) => {
        seenLaunchArgs.push([...launch.args])
        const exitHandlers = new Set<() => void>()
        let exited = false
        return {
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: {} }
          }),
          start: async () => ({
            kind: 'new' as const,
            sessionId: 'probe-1',
            response: {
              sessionId: 'probe-1',
              configOptions: [
                {
                  id: 'model',
                  name: 'Model',
                  category: 'model',
                  type: 'select',
                  currentValue: '["custom","model-a"]',
                  options: [{ value: '["custom","model-a"]', name: 'Model A' }]
                }
              ]
            }
          }),
          setConfigOption: async () => ({ configOptions: [] }),
          deleteSession: async () => ({}),
          close: async () => {
            if (!exited) {
              exited = true
              exitHandlers.forEach((handler) => handler())
            }
            return true
          },
          onExit: (handler) => {
            if (exited) {
              handler()
              return
            }
            exitHandlers.add(handler)
          }
        }
      }
    })

    const accountHome = { variable: 'DSH_HOME' as const, path: dshHome }
    const resolvedBefore = await probe.resolve!(accountHome, '', 'recover')
    await resolvedBefore.run()

    expect(seenLaunchArgs).toHaveLength(1)
    expect(seenLaunchArgs[0]!.slice(0, 4)).toEqual([
      '--profile',
      'custom-acp',
      '--patch',
      extraPatch
    ])
    // Orca's isolation patch must remain last so probes never write to user history.
    expect(seenLaunchArgs[0]![4]).toBe('--patch')
    expect(seenLaunchArgs[0]![5]).toContain('session-persistence.patch.json')

    writeFileSync(extraPatch, '- id: custom-provider\n')
    const resolvedAfterExtraEdit = await probe.resolve!(accountHome, '', 'recover')
    expect(resolvedAfterExtraEdit.inputStamp).not.toBe(resolvedBefore.inputStamp)

    writeFileSync(profilePatch, '- id: custom-profile-change\n')
    const resolvedAfterProfileEdit = await probe.resolve!(accountHome, '', 'recover')
    expect(resolvedAfterProfileEdit.inputStamp).not.toBe(resolvedAfterExtraEdit.inputStamp)
  })

  it('does not forward userLaunchArgs into model probes for specs that do not opt in', async () => {
    const root = tempDir('copilot-probe-no-user-args-')
    let called = false
    const probe = createAcpModelCatalogProbe(COPILOT_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({ HOME: root, PATH: '/usr/bin:/bin' }),
      resolveCommand: () => '/usr/local/bin/copilot',
      resolveLaunchArgs: () => {
        called = true
        return ['--add-dir', './nonexistent-workspace-dir']
      },
      homePath: root,
      dataDirectory: join(root, 'data')
    })

    const resolved = await probe.resolve!(
      { variable: 'COPILOT_HOME', path: join(root, '.copilot') },
      ''
    )
    expect(called).toBe(false)
    expect(resolved.identity).not.toHaveProperty('userArgs')
  })
})

function resolveDshLaunch(input: {
  root: string
  inheritedEnv: NodeJS.ProcessEnv
  sessionId: string
  baseEnv?: Record<string, string>
  launchEnv?: Record<string, string>
  launchArgs?: string[]
  sessionEnv?: Record<string, string>
  readOnly?: ReadOnlySessionMode
}) {
  const { root, inheritedEnv, sessionId, baseEnv, launchEnv, launchArgs, sessionEnv, readOnly } =
    input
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
      resolveLaunchArgs: () => launchArgs ?? [],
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
