import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import {
  acpPermissionModeRequiresAcquisition,
  applyAcpPermissionModeWithDeferral
} from '../acp/options/acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from '../acp/options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { COPILOT_LAUNCH_SPEC } from '../copilot/copilot-acp-launch-spec'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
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
    expect(tidy.args).toContain(patchPath)
    expect(JSON.parse(readFileSync(patchPath, 'utf8'))).toEqual([
      { id: 'session-persistence-jsonl', config: { root: join(runFolder, 'sessions') } },
      { id: 'session-query-sqlite', disabled: true }
    ])
    expect(statSync(join(runFolder, 'sessions')).isDirectory()).toBe(true)
    expect(resolveProviderChildEnv(tidy, inheritedEnv).DSH_HOME).toBe(dshHome)
    await tidy.release?.()

    const chat = await resolveDshLaunch({ root, inheritedEnv, sessionId: 'dsh-chat-2' })
    expect(chat.toolFree).toBeUndefined()
    await chat.release?.()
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
    // Orca's per-launch instructions/permissions patch remains last.
    expect(customProfileChat.args.slice(0, 4)).toEqual([
      '--profile',
      'web',
      '--patch',
      join(root, 'acp-overlay.yml')
    ])
    expect(customProfileChat.args[4]).toBe('--patch')
    expect(customProfileChat.args[5]).toContain('orca-instructions.patch.json')
    expect(customProfileChat.args).toHaveLength(6)
    await customProfileChat.release?.()

    const patchOnlyChat = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-patch-only-1',
      launchArgs: ['--patch', '~/providers.yml']
    })
    expect(patchOnlyChat.args.slice(0, 4)).toEqual([
      '--profile',
      'acp',
      '--patch',
      join(root, 'providers.yml')
    ])
    expect(patchOnlyChat.args[4]).toBe('--patch')
    expect(patchOnlyChat.args[5]).toContain('orca-instructions.patch.json')
    expect(patchOnlyChat.args).toHaveLength(6)
    await patchOnlyChat.release?.()

    const toolFree = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-tool-free-1',
      readOnly: 'reply-only',
      launchArgs: ['--profile', 'web', '--patch', './acp-overlay.yml']
    })
    expect(toolFree.args.slice(0, 2)).toEqual(['--profile', 'acp'])
    expect(toolFree.args).not.toContain('web')
    expect(toolFree.args).not.toContain(join(root, 'acp-overlay.yml'))
    expect(toolFree.args.some((arg) => arg.endsWith('session-persistence.patch.json'))).toBe(true)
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

describe('DSH full-access permission boundary (#73094)', () => {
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
    expect(fullChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(fullChildEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    await fullLaunch.release?.()

    // Windows case variants remain deleted while the canonical key survives.
    const winEnv: Record<string, string> = { Dsh_Permission_Mode: 'workspace-write', KEEP: '1' }
    const winInherited: NodeJS.ProcessEnv = {
      dsh_permission_mode: 'workspace-write',
      DSH_PERMISSION_MODE: 'workspace-write'
    }
    const winOverlaid = overlayLaunchEnvironment(
      { env: winEnv, envToDelete: scrubDshAcpEnvironment(winEnv, winInherited, 'win32') },
      'win32',
      DSH_LAUNCH_SPEC.fullAccessEnv
    )
    const winMerged = mergeSessionEnvironment(
      { dsh_permission_mode: 'workspace-write' },
      winOverlaid.env,
      winOverlaid.envToDelete,
      'win32'
    )
    const winChildEnv = resolveProviderChildEnv(
      { env: winMerged.env, envToDelete: winMerged.inheritedEnvToDelete },
      winInherited
    )
    expect(winChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(winChildEnv.Dsh_Permission_Mode).toBeUndefined()
    expect(winChildEnv.dsh_permission_mode).toBeUndefined()

    const dangerInherited: NodeJS.ProcessEnv = { DSH_PERMISSION_MODE: 'danger-full-access' }
    for (const readOnly of ['look-around', 'reply-only'] as const) {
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
      expect(resolveProviderChildEnv(roLaunch, dangerInherited).DSH_PERMISSION_MODE).toBeUndefined()
      await roLaunch.release?.()
    }

    for (const mode of ['ask', 'accept-edits', 'own'] as const) {
      const restricted = await resolveDshLaunch({
        root,
        inheritedEnv: dangerInherited,
        sessionId: `dsh-mode-${mode}`,
        permissionMode: mode,
        baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        sessionEnv: { DSH_PERMISSION_MODE: 'danger-full-access' }
      })
      await restricted.release?.()
      expect(
        resolveProviderChildEnv(restricted, dangerInherited).DSH_PERMISSION_MODE
      ).toBeUndefined()
    }
  })

  it('requires a restart when switching DSH between ask and full-access', async () => {
    const makeSession = (fullAccess: boolean, permission: AgentChatPermissionChoice) => ({
      spec: DSH_LAUNCH_SPEC,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: live permission checks read only connection.kept.agentExited.
      connection: { kept: { agentExited: false } } as LivePermissionSession['connection'],
      options: new AcpStructuredOptions(DSH_LAUNCH_SPEC.dialect),
      turns: { running: false },
      ...acpLaunchPermission(DSH_LAUNCH_SPEC, fullAccess, permission)
    })

    const askSession = makeSession(false, 'ask')
    expect(acpModeTakesLive(askSession, 'full-access')).toBe(false)
    await applyAcpPermissionModeWithDeferral(askSession, 'full-access', { timeoutMs: 1_000 })
    expect(acpRunningPermission(askSession)).toBe('ask')
    expect(acpPermissionModeRequiresAcquisition(askSession, 'full-access')).toBe(true)

    const fullSession = makeSession(true, 'full-access')
    expect(fullSession.launchArgsGrantFullAccess).toBe(true)
    expect(acpModeTakesLive(fullSession, 'ask')).toBe(false)
    await applyAcpPermissionModeWithDeferral(fullSession, 'ask', { timeoutMs: 1_000 })
    expect(acpRunningPermission(fullSession)).toBe('full-access')
    expect(acpPermissionModeRequiresAcquisition(fullSession, 'ask')).toBe(true)
  })
})

describe('DSH saved session permissions (#76733)', () => {
  it.each([
    { saved: ['workspace-write', 'ask'], full: true, runs: ['workspace-write', 'ask'], kept: true },
    {
      saved: ['workspace-write', 'never'],
      full: true,
      runs: ['workspace-write', 'ask'],
      kept: true
    },
    { saved: ['read-only', null], full: true, runs: ['read-only', 'ask'], kept: true },
    { saved: ['danger-full-access', 'ask'], full: true, runs: ['danger-full-access', 'ask'] },
    { saved: [null, 'ask'], full: true, runs: ['danger-full-access', 'ask'] },
    { saved: ['danger-full-access', 'never'], full: true, runs: ['danger-full-access', 'never'] },
    { saved: [null, null], full: true, runs: ['danger-full-access', 'never'] },
    { saved: ['danger-full-access', 'never'], full: false, runs: ['workspace-write', 'ask'] },
    { saved: [null, null], full: false, runs: ['workspace-write', 'ask'] }
  ])(
    'opens $saved with full access $full as $runs and logs no grant',
    async ({ saved, full, runs, kept }) => {
      const opened = await openSavedDshSession(saved, full)
      expect(opened.running()).toEqual(runs)
      expect(opened.appended).not.toContain('danger-full-access')
      expect(opened.appended).not.toContain('never')
      expect(await opened.reopenNotice()).toBe(kept ? 'dsh-sandbox-kept' : null)
    }
  )

  it('reopens with the saved sandbox even if the notice folder disappeared', async () => {
    const opened = await openSavedDshSession(['workspace-write', 'never'], true, {
      removeLaunchFolder: true
    })
    expect(opened.running()).toEqual(['workspace-write', 'ask'])
    expect(await opened.reopenNotice()).toBeNull()
  })

  it('refuses an Ask session whose elevated settings cannot be revoked', async () => {
    await expect(
      openSavedDshSession(['danger-full-access', 'never'], false, { revocable: false })
    ).rejects.toThrow('DSH cannot apply this permission')
  })
})

describe('DSH entries that wait for permissionPresets (#78767)', () => {
  it.each([
    // DSH copies a reported 'danger-full-access' into every subagent's log.
    { full: true, launched: 'danger-full-access', reported: 'custom', other: 'workspace-write' },
    {
      full: false,
      launched: 'workspace-write',
      reported: 'workspace-write',
      other: 'danger-full-access'
    }
  ])(
    'cannot put a grant in a session log with full access $full',
    async ({ full, launched, reported, other }) => {
      const opened = await openSavedDshSession([null, null], full)
      expect(opened.presets?.current(opened.session)).toBe(reported)
      expect(() => opened.presets?.set(opened.session, launched)).not.toThrow()
      expect(() => opened.presets?.set(opened.session, other)).toThrow()
      expect(() => opened.presets?.apply(opened.session, other)).toThrow()
      expect(opened.appended).toEqual([])
    }
  )
})

type ProvidedDshPresets = {
  current: (session: object) => string
  set: (session: object, name: string) => void
  apply: (session: object, name: string) => void
}

/** Runs the generated DSH plugin against DSH's own rule: last logged value, else the launch default. */
async function openSavedDshSession(
  [savedSandbox, savedApproval]: (string | null)[],
  fullAccess: boolean,
  { revocable = true, removeLaunchFolder = false } = {}
) {
  const dir = tempDir('dsh-plugin-')
  const unused = async (): Promise<string> => {
    throw new Error('DSH writes only to its own folder')
  }
  const launch = await DSH_LAUNCH_SPEC.instructions?.launch({
    text: '',
    fullAccess,
    file: unused,
    folder: unused,
    emptyFolder: async () => dir,
    env: {},
    cwd: dir,
    version: null
  })
  const logged = { sandbox: savedSandbox ?? undefined, approval: savedApproval ?? undefined }
  const appended: string[] = []
  const session = {
    header: {},
    append: (type: string, data: { mode?: string; policy?: string }) => {
      appended.push(data.mode ?? data.policy ?? type)
      if (revocable) {
        logged.sandbox = data.mode ?? logged.sandbox
        logged.approval = data.policy ?? logged.approval
      }
    }
  }
  const sandbox = () => logged.sandbox ?? (fullAccess ? 'danger-full-access' : 'workspace-write')
  const policy = fullAccess ? 'never' : 'ask'
  const created: ((event: { agent: { session: typeof session } }) => void)[] = []
  let presets: ProvidedDshPresets | undefined
  const plugin = await import(pathToFileURL(join(dir, 'orca-instructions.mjs')).href)
  plugin.apply({
    sandboxPolicy: { resolve: () => ({ mode: sandbox() }), overrideOf: () => logged.sandbox },
    approval: { config: { policy }, overrideOf: () => logged.approval },
    on: (_event: string, listener: (typeof created)[number]) => created.push(listener),
    get: () => undefined,
    provide: (name: string, service: ProvidedDshPresets) => {
      if (name === 'permissionPresets') {
        presets = service
      }
    }
  })
  if (removeLaunchFolder) {
    await launch?.release?.()
  }
  created.forEach((listener) => listener({ agent: { session } }))
  return {
    session,
    presets,
    appended,
    running: () => [sandbox(), logged.approval ?? policy],
    reopenNotice: async () => (await launch?.reopenNotice?.()) ?? null
  }
}

function resolveDshLaunch(input: {
  root: string
  inheritedEnv: NodeJS.ProcessEnv
  sessionId: string
  permissionMode?: AgentChatPermissionChoice
  baseEnv?: Record<string, string>
  launchEnv?: Record<string, string>
  launchArgs?: string[]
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
    launchArgs,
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
    permissionMode
  })
}
