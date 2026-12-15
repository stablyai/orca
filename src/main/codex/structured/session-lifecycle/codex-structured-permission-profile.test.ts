import { describe, expect, it, vi } from 'vitest'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  dropMcpAppModelContext,
  peekMcpAppModelContext,
  setMcpAppModelContext
} from '../../../native-chat/mcp-apps/mcp-app-model-context'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { noteCodexSharedServerSkillRoots } from '../../app-server/shared-servers/codex-shared-server-lease-requests'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { isRecord } from '../launch/codex-structured-permission-profile'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { dispatchCodexTurn, startCodexTurn } from '../turns/codex-structured-turn-start'
import { openCodexStructuredSession } from './codex-structured-session-start'
import {
  CodexAcquisitionRegistry,
  type CodexSession,
  type CodexStructuredLaunch
} from './codex-structured-session-state'

type Call = { method: string; params: Record<string, unknown> | undefined }

const wsSandbox = {
  type: 'workspaceWrite' as const,
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false
}

function codexServer(
  config: Record<string, unknown> | Error,
  answer?: (method: string, params: Record<string, unknown> | undefined) => unknown
) {
  const calls: Call[] = []
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params })
    const custom = await answer?.(method, params)
    if (custom !== undefined) {
      return custom
    }
    if (method === 'config/read') {
      if (config instanceof Error) {
        throw config
      }
      return { config, origins: {} }
    }
    if (method === 'configRequirements/read') {
      return { requirements: null }
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      const id = method === 'thread/resume' ? String(params?.threadId) : 'thread-1'
      const profileId = typeof params?.permissions === 'string' ? params.permissions : null
      const sandboxType =
        params?.sandbox === 'read-only' ||
        profileId === 'my-ro' ||
        profileId?.startsWith('__orca_ask_readonly')
          ? 'readOnly'
          : params?.sandbox === 'danger-full-access'
            ? 'dangerFullAccess'
            : profileId === 'root-write'
              ? 'externalSandbox'
              : 'workspaceWrite'
      return {
        thread: { id, turns: [] },
        model: 'gpt-5',
        serviceTier: null,
        approvalPolicy: params?.approvalPolicy ?? 'on-request',
        approvalsReviewer: params?.approvalsReviewer ?? 'user',
        activePermissionProfile: profileId ? { id: profileId, extends: null } : null,
        sandbox:
          sandboxType === 'workspaceWrite'
            ? { ...wsSandbox, networkAccess: Boolean(profileId) }
            : sandboxType === 'externalSandbox'
              ? { type: 'externalSandbox', networkAccess: 'restricted' }
              : { type: sandboxType }
      }
    }
    if (method === 'turn/start') {
      return { turn: { id: 'turn-1' } }
    }
    return {}
  })
  const connection: CodexAppServerConnection = {
    pid: 1234,
    closed: false,
    request,
    notify: vi.fn(),
    respond: vi.fn(() => true),
    respondWithError: vi.fn(),
    close: vi.fn(async () => true)
  }
  return { connection, calls }
}

function sendTurn(session: CodexSession, id: string, mode: AgentChatPermissionChoice) {
  return startCodexTurn(session, {
    clientMessageId: id,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
    admitFreshInput: async (enqueue) => enqueue(mode, false)
  })
}

async function openSession(
  connection: CodexAppServerConnection,
  permissionMode: AgentChatPermissionChoice,
  extraLaunch: Omit<Partial<CodexStructuredLaunch>, 'visuals'> & {
    visuals?: CodexStructuredLaunch['visuals'] | null
  } = {}
) {
  const sessions = new Map<string, CodexSession>()
  const acquisitions = new CodexAcquisitionRegistry()
  const { attempt } = acquisitions.start('s1')
  attempt.acquisitionGeneration = 'g1'
  const { visuals: visualsOverride, ...restExtra } = extraLaunch
  const defaultVisuals: CodexStructuredLaunch['visuals'] = {
    folder: '/scratch',
    skill: { skillsRoot: '/skills', pluginDir: '/plugin' }
  }
  const visuals = visualsOverride === undefined ? defaultVisuals : visualsOverride
  const launch: CodexStructuredLaunch = {
    command: 'codex',
    args: ['app-server'],
    cwd: '/work',
    codexHome: '',
    resumeThreadId: null,
    ...(visuals ? { visuals } : {}),
    ...(permissionMode === 'own'
      ? {}
      : { permissionPolicy: codexStructuredPermissionPolicy(permissionMode) }),
    ...restExtra
  }
  const warn = vi.fn()
  const start: Parameters<typeof openCodexStructuredSession>[0] = {
    input: {
      identity: {
        sessionId: 's1',
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-1',
      permissionMode
    },
    deps: {
      resolveLaunch: async () => launch,
      logger: { warn, error: vi.fn() }
    },
    launch,
    account: undefined,
    sessions,
    acquisitions,
    attempt,
    connection,
    translator: null,
    dispatchEchoes: createCodexDispatchEchoes(),
    subagentExecutions: new CodexSubagentExecutions(),
    setPrimaryThreadId: vi.fn(),
    forceCloseUnexpected: vi.fn()
  }
  const openInput: Parameters<typeof openCodexStructuredSession>[1] = {
    sessionId: 's1',
    fence: 1,
    acquisitionGeneration: 'g1',
    signal: new AbortController().signal
  }
  await openCodexStructuredSession(start, openInput)
  return { sessions, warn }
}

describe('Codex default_permissions profile handling', () => {
  const devConfig = {
    default_permissions: 'my-dev',
    permissions: {
      'my-dev': {
        description: null,
        extends: ':workspace',
        workspace_roots: null,
        filesystem: {
          glob_scan_max_depth: null,
          '/work/.env': 'deny',
          '/extra': 'write'
        },
        network: {
          enabled: true,
          proxy_url: null,
          allow_local_binding: true
        },
        credentials: null
      }
    }
  }

  it('sends permissions instead of sandbox on auto thread/start, pre-seeds derived ask, and reuses config/read', async () => {
    const server = codexServer(devConfig)
    const { sessions } = await openSession(server.connection, 'auto')

    expect(server.calls.filter((call) => call.method === 'config/read')).toHaveLength(1)
    const started = server.calls.find((call) => call.method === 'thread/start')
    expect(started?.params).toMatchObject({
      cwd: '/work',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'my-dev',
      config: {
        'permissions.__orca_ask_readonly': {
          extends: ':read-only',
          filesystem: { '/work/.env': 'deny', '/extra': 'read' },
          network: { enabled: true, allow_local_binding: true }
        }
      }
    })
    expect(started?.params).not.toHaveProperty('sandbox')

    const session = sessions.get('s1')
    expect(session?.permissions?.acquiredPermissionProfile).toBe('my-dev')
    expect(session?.permissions?.supportsPermissionProfiles).toBe(true)
    expect(session?.reportedOptions.reportedPermissionMode).toBe('auto')
  })

  it('preserves exact whitespace profile names and never mistakes a trimmed read-only sibling for a writable parent', async () => {
    const whitespaceConfig = {
      default_permissions: 'demo',
      permissions: {
        demo: { extends: ' base ', filesystem: { '/work/.env': 'deny' } },
        ' base ': { extends: ':workspace', filesystem: { '/work/spaced-secret': 'deny' } },
        base: { extends: ':read-only', filesystem: { '/work/trimmed-secret': 'deny' } }
      }
    }
    const server = codexServer(whitespaceConfig)
    await openSession(server.connection, 'ask', { visuals: null })

    const started = server.calls.find((call) => call.method === 'thread/start')
    expect(started?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly',
      config: {
        'permissions.__orca_ask_readonly': {
          extends: ':read-only',
          filesystem: { '/work/.env': 'deny', '/work/spaced-secret': 'deny' }
        }
      }
    })
    const derivedConfig =
      isRecord(started?.params?.config) &&
      isRecord(started.params.config['permissions.__orca_ask_readonly'])
        ? started.params.config['permissions.__orca_ask_readonly']
        : undefined
    const derivedFs =
      derivedConfig && isRecord(derivedConfig.filesystem) ? derivedConfig.filesystem : {}
    expect(derivedFs).not.toHaveProperty('/work/trimmed-secret')
    expect(started?.params).not.toHaveProperty('sandbox')
  })

  it('rejects Ask mode open if Codex returns a writable sandbox or mismatched/null/missing activePermissionProfile receipt', async () => {
    const roConfig = {
      default_permissions: 'my-ro',
      permissions: { 'my-ro': { extends: ':read-only' } }
    }
    const startReply = (id: string, extra: Record<string, unknown>) => (method: string) =>
      method === 'thread/start' || method === 'thread/resume'
        ? {
            thread: { id, turns: [] },
            model: 'gpt-5',
            serviceTier: null,
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            ...extra
          }
        : undefined
    const expectAskOpenReject = (id: string, extra: Record<string, unknown>, match: RegExp) =>
      expect(
        openSession(codexServer(roConfig, startReply(id, extra)).connection, 'ask', {
          visuals: null
        })
      ).rejects.toThrow(match)
    await expectAskOpenReject(
      't-bad',
      {
        activePermissionProfile: { id: '__orca_ask_readonly', extends: ':read-only' },
        sandbox: wsSandbox
      },
      /sandbox "workspaceWrite" instead of readOnly/
    )
    await expectAskOpenReject(
      't-mismatch',
      {
        activePermissionProfile: { id: 'other-profile', extends: ':read-only' },
        sandbox: { type: 'readOnly' }
      },
      /activePermissionProfile "other-profile" instead of "__orca_ask_readonly"/
    )
    await expectAskOpenReject(
      't-omitted',
      { sandbox: { type: 'readOnly' } },
      /activePermissionProfile "null" instead of "__orca_ask_readonly"/
    )
    await expectAskOpenReject(
      't-null',
      { activePermissionProfile: null, sandbox: { type: 'readOnly' } },
      /activePermissionProfile "null" instead of "__orca_ask_readonly"/
    )

    // On Auto open/resume, omitting activePermissionProfile must preserve the thread profile on turns.
    for (const resumeThreadId of [null, 't-auto-omitted']) {
      const omittedAutoServer = codexServer(
        devConfig,
        startReply('t-auto-omitted', { approvalsReviewer: 'auto_review', sandbox: wsSandbox })
      )
      const omittedAutoRun = await openSession(omittedAutoServer.connection, 'auto', {
        resumeThreadId,
        visuals: null
      })
      const session = omittedAutoRun.sessions.get('s1')
      expect(session?.permissions?.acquiredPermissionProfile).toBeUndefined()
      expect(session?.permissions?.installedDerivedAsk).toBeUndefined()
      if (session) {
        await sendTurn(session, 'msg-auto-omitted', 'auto')
        const autoTurn = omittedAutoServer.calls.find((call) => call.method === 'turn/start')
        expect(autoTurn?.params).toMatchObject({
          approvalPolicy: 'on-request',
          approvalsReviewer: 'auto_review'
        })
        expect(autoTurn?.params).not.toHaveProperty('sandboxPolicy')
        expect(autoTurn?.params).not.toHaveProperty('permissions')
        await sendTurn(session, 'msg-full-break', 'full-access')
        await expect(sendTurn(session, 'msg-auto-back', 'auto')).rejects.toBeInstanceOf(
          StructuredAgentSessionInputNotAdmitted
        )
      }
    }

    // Timeout-omitted Auto open returning workspaceWrite without activePermissionProfile must also inherit on turns.
    const timeoutInheritServer = codexServer(
      new CodexAppServerTimeoutError('codex app-server config/read exceeded 2000ms'),
      startReply('t-timeout-ws', { approvalsReviewer: 'auto_review', sandbox: wsSandbox })
    )
    const timeoutInheritRun = await openSession(timeoutInheritServer.connection, 'auto', {
      visuals: null
    })
    const timeoutSession = timeoutInheritRun.sessions.get('s1')
    if (timeoutSession) {
      await sendTurn(timeoutSession, 'msg-timeout-auto', 'auto')
      const timeoutTurn = timeoutInheritServer.calls.find((call) => call.method === 'turn/start')
      expect(timeoutTurn?.params).not.toHaveProperty('sandboxPolicy')
      expect(timeoutTurn?.params).not.toHaveProperty('permissions')
    }
  })

  it('opens read-only user profiles via an immutable derived Ask snapshot and forces re-acquisition if the profile turns writable mid-session', async () => {
    let mutableConfig: Record<string, unknown> = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':read-only' } }
    }
    const server = codexServer({}, (method) => {
      if (method === 'config/read') {
        return { config: mutableConfig, origins: {} }
      }
      return undefined
    })
    const { sessions } = await openSession(server.connection, 'ask', { visuals: null })

    const started = server.calls.find((call) => call.method === 'thread/start')
    expect(started?.params).toMatchObject({
      permissions: '__orca_ask_readonly',
      config: { 'permissions.__orca_ask_readonly': { extends: ':read-only' } }
    })
    const session = sessions.get('s1')
    expect(session?.reportedOptions.reportedPermissionMode).toBe('ask')
    if (!session) {
      return
    }

    // Mutate demo in config.toml from :read-only to :workspace; consecutive Ask must trigger re-acquire, never replay demo.
    mutableConfig = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':workspace' } }
    }
    await expect(sendTurn(session, 'msg-after-mutate', 'ask')).rejects.toBeInstanceOf(
      StructuredAgentSessionInputNotAdmitted
    )
    expect(server.calls.filter((call) => call.method === 'turn/start')).toEqual([])
  })

  it('derives a collision-free read-only profile for Ask mode preserving denies and switches Auto <-> Ask in place', async () => {
    const collidingConfig = {
      ...devConfig,
      permissions: {
        ...devConfig.permissions,
        __orca_ask_readonly: { extends: ':read-only' }
      }
    }
    const server = codexServer(collidingConfig)
    const { sessions } = await openSession(server.connection, 'ask', { visuals: null })

    const started = server.calls.find((call) => call.method === 'thread/start')
    expect(started?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly_1',
      config: {
        'permissions.__orca_ask_readonly_1': {
          extends: ':read-only',
          filesystem: { '/work/.env': 'deny', '/extra': 'read' },
          network: { enabled: true, allow_local_binding: true }
        }
      }
    })
    const session = sessions.get('s1')
    expect(session?.reportedOptions.reportedPermissionMode).toBe('ask')
    if (!session) {
      return
    }

    await sendTurn(session, 'msg-auto', 'auto')
    expect(session.reportedOptions.reportedPermissionMode).toBe('auto')

    await sendTurn(session, 'msg-ask-again', 'ask')
    const turnCalls = server.calls.filter((call) => call.method === 'turn/start')
    expect(turnCalls[0].params).toMatchObject({
      permissions: 'my-dev',
      approvalsReviewer: 'auto_review'
    })
    expect(turnCalls[1].params).toMatchObject({
      permissions: '__orca_ask_readonly_1',
      approvalsReviewer: 'user'
    })
    expect(turnCalls[1].params).not.toHaveProperty('sandboxPolicy')
    expect(session.reportedOptions.reportedPermissionMode).toBe('ask')
  })

  it('refuses Ask mode when a custom profile has unknown fields or credentials, while keeping bot readOnly runs on legacy read-only', async () => {
    const unknownFieldConfig = {
      default_permissions: 'custom-ext',
      permissions: {
        'custom-ext': { extends: ':workspace', custom_future_flag: true }
      }
    }
    const userServer = codexServer(unknownFieldConfig)
    await expect(openSession(userServer.connection, 'ask', { visuals: null })).rejects.toThrow(
      /unrecognized field "custom_future_flag"/
    )

    const botServer = codexServer(unknownFieldConfig)
    const botRun = await openSession(botServer.connection, 'ask', {
      readOnly: 'look-around',
      visuals: null
    })
    const botStart = botServer.calls.find((call) => call.method === 'thread/start')
    expect(botStart?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'read-only'
    })
    expect(botStart?.params).not.toHaveProperty('permissions')
    const botSession = botRun.sessions.get('s1')
    expect(botSession).toBeDefined()
    const readsBeforeTurn = botServer.calls.filter((call) => call.method === 'config/read').length
    if (botSession) {
      await sendTurn(botSession, 'msg-bot-ro', 'ask')
    }
    expect(botServer.calls.filter((call) => call.method === 'config/read')).toHaveLength(
      readsBeforeTurn
    )
    expect(botServer.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly' }
    })
  })

  it('surfaces real config/read errors and Ask timeouts, while Auto tolerates transient config/read timeouts by omitting sandbox', async () => {
    const badConfigServer = codexServer(
      new CodexAppServerRequestError(
        'config/read',
        -32603,
        'codex app-server config/read failed: default_permissions requires a `[permissions]` table'
      )
    )
    await expect(openSession(badConfigServer.connection, 'auto')).rejects.toThrow(
      /config\/read failed/
    )

    const askTimeoutServer = codexServer(
      new CodexAppServerTimeoutError('codex app-server config/read exceeded 2000ms')
    )
    await expect(
      openSession(askTimeoutServer.connection, 'ask', { visuals: null })
    ).rejects.toThrow(/exceeded 2000ms/)

    // Auto launch survives transient config/read timeout by omitting sandbox (preserving any Codex profile).
    const autoTimeoutServer = codexServer(
      new CodexAppServerTimeoutError('codex app-server config/read exceeded 2000ms'),
      (method) =>
        method === 'thread/start'
          ? {
              thread: { id: 't-timeout-auto', turns: [] },
              model: 'gpt-5',
              serviceTier: null,
              approvalPolicy: 'on-request',
              approvalsReviewer: 'auto_review',
              activePermissionProfile: null,
              sandbox: { type: 'readOnly' }
            }
          : undefined
    )
    const linkedRefused = vi.fn()
    const autoTimeoutRun = await openSession(autoTimeoutServer.connection, 'auto', {
      linkedSkillsRoot: '/linked-skills',
      linkedSkillsRefused: linkedRefused
    })
    const autoTimeoutStart = autoTimeoutServer.calls.find((call) => call.method === 'thread/start')
    expect(autoTimeoutStart?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review'
    })
    expect(autoTimeoutStart?.params).not.toHaveProperty('sandbox')
    expect(autoTimeoutStart?.params).not.toHaveProperty('permissions')
    expect(
      autoTimeoutServer.calls.find((call) => call.method === 'skills/extraRoots/set')?.params
    ).toEqual({ extraRoots: ['/linked-skills'] })
    expect(linkedRefused).not.toHaveBeenCalled()
    expect(autoTimeoutRun.sessions.get('s1')?.permissions?.launchSandboxIntact).toBe(false)
    expect(autoTimeoutRun.sessions.get('s1')?.permissions?.visualsFolder).toBeUndefined()

    const badExtendsServer = codexServer(devConfig, (method) => {
      if (method === 'thread/start') {
        throw new CodexAppServerRequestError(
          'thread/start',
          -32600,
          'codex app-server thread/start failed: failed to load configuration: permissions profile `my-full` cannot extend unsupported built-in profile `:danger-full-access`',
          'failed to load configuration: permissions profile `my-full` cannot extend unsupported built-in profile `:danger-full-access`'
        )
      }
      return undefined
    })
    await expect(
      openSession(badExtendsServer.connection, 'auto', { visuals: null })
    ).rejects.toThrow(/cannot extend unsupported built-in profile/)
    expect(badExtendsServer.calls.filter((call) => call.method === 'thread/start')).toHaveLength(1)
  })

  it('falls back to legacy sandbox in Auto on older-CLI permissions rejection, but fails closed in Ask for named profiles', async () => {
    const oldConfigReadServer = codexServer(
      new CodexAppServerUnsupportedError('codex app-server does not support config/read')
    )
    const oldConfigReadRun = await openSession(oldConfigReadServer.connection, 'auto', {
      visuals: null
    })
    expect(
      oldConfigReadServer.calls.find((call) => call.method === 'thread/start')?.params
    ).toMatchObject({
      sandbox: 'workspace-write'
    })
    const oldAutoSession = oldConfigReadRun.sessions.get('s1')
    if (oldAutoSession) {
      await sendTurn(oldAutoSession, 'msg-legacy-auto', 'auto')
      expect(
        oldConfigReadServer.calls.find((call) => call.method === 'turn/start')?.params
      ).toMatchObject({ sandboxPolicy: wsSandbox })
    }

    const expFallbackServer = codexServer(devConfig, (method, params) => {
      if (method === 'thread/start' && params?.permissions) {
        throw new CodexAppServerRequestError(
          'thread/start',
          -32600,
          'codex app-server thread/start failed: thread/start.permissions requires experimentalApi capability',
          'thread/start.permissions requires experimentalApi capability'
        )
      }
      return undefined
    })
    const expRun = await openSession(expFallbackServer.connection, 'auto', { visuals: null })
    const starts = expFallbackServer.calls.filter((call) => call.method === 'thread/start')
    expect(starts).toHaveLength(2)
    expect(starts[0].params).toHaveProperty('permissions', 'my-dev')
    expect(starts[1].params).toHaveProperty('sandbox', 'workspace-write')
    expect(starts[1].params).not.toHaveProperty('permissions')
    expect(starts[1].params?.config).toBeUndefined()
    const expSession = expRun.sessions.get('s1')
    expect(expSession?.permissions?.supportsPermissionProfiles).toBe(false)
    // Switching that legacy Auto session to Ask must fail closed instead of stripping profile deny rules.
    if (expSession) {
      await expect(sendTurn(expSession, 'msg-ask-after-legacy-auto', 'ask')).rejects.toThrow(
        /does not support permission profiles/
      )
    }
    // Opening Ask directly with a named profile must fail closed without retrying legacy read-only.
    await expect(
      openSession(expFallbackServer.connection, 'ask', { visuals: null })
    ).rejects.toThrow(/requires experimentalApi/)
    expect(expFallbackServer.calls.filter((call) => call.method === 'thread/start')).toHaveLength(3)

    const resumeFallbackServer = codexServer(devConfig, (method, params) => {
      if (method === 'thread/resume' && params?.permissions) {
        throw new CodexAppServerRequestError(
          'thread/resume',
          -32602,
          'codex app-server thread/resume failed: Invalid params: unknown field `permissions`',
          'Invalid params: unknown field `permissions`'
        )
      }
      return undefined
    })
    await openSession(resumeFallbackServer.connection, 'auto', {
      resumeThreadId: 'thread-old',
      visuals: null
    })
    const resumes = resumeFallbackServer.calls.filter((call) => call.method === 'thread/resume')
    expect(resumes).toHaveLength(2)
    expect(resumes[1].params).toHaveProperty('sandbox', 'workspace-write')
    expect(resumes[1].params).not.toHaveProperty('permissions')
    await expect(
      openSession(resumeFallbackServer.connection, 'ask', {
        resumeThreadId: 'thread-ask-old',
        visuals: null
      })
    ).rejects.toThrow(/unknown field `permissions`/)
    expect(
      resumeFallbackServer.calls.filter((call) => call.method === 'thread/resume')
    ).toHaveLength(3)
  })

  it('keeps reportedPermissionMode null for externalSandbox (:root = write) on open, turn 1, and Ask -> Auto switches', async () => {
    const rootWriteConfig = {
      default_permissions: 'root-write',
      permissions: { 'root-write': { extends: null, filesystem: { ':root': 'write' } } }
    }
    const autoServer = codexServer(rootWriteConfig)
    const autoRun = await openSession(autoServer.connection, 'auto', { visuals: null })
    const autoSession = autoRun.sessions.get('s1')
    expect(autoSession?.reportedOptions.reportedPermissionMode).toBeNull()
    if (!autoSession) {
      return
    }
    await sendTurn(autoSession, 'msg-root-1', 'auto')
    expect(autoSession.reportedOptions.reportedPermissionMode).toBeNull()

    const askServer = codexServer(rootWriteConfig)
    const askRun = await openSession(askServer.connection, 'ask', { visuals: null })
    const askSession = askRun.sessions.get('s1')
    expect(askSession?.reportedOptions.reportedPermissionMode).toBe('ask')
    if (!askSession) {
      return
    }
    await sendTurn(askSession, 'msg-root-switch', 'auto')
    expect(askSession.reportedOptions.reportedPermissionMode).toBeNull()
  })

  it('degrades visuals without claiming scratch folder writability when the custom profile omits it, and preserves visuals when permitted', async () => {
    const restrictedServer = codexServer({
      ...devConfig,
      shell_environment_policy: { exclude: ['SECRET_TOKEN'] }
    })
    const restrictedRun = await openSession(restrictedServer.connection, 'auto')

    expect(
      restrictedServer.calls.filter((call) => call.method === 'skills/extraRoots/set')
    ).toEqual([])
    const restrictedStart = restrictedServer.calls.find((call) => call.method === 'thread/start')
    expect(restrictedStart?.params?.config).toMatchObject({
      'shell_environment_policy.exclude': ['SECRET_TOKEN', 'ORCA_CHAT_SCRATCH_DIR']
    })
    expect(restrictedStart?.params?.config).not.toHaveProperty(
      'sandbox_workspace_write.writable_roots'
    )
    expect(restrictedStart?.params?.config).not.toHaveProperty(
      'shell_environment_policy.set.ORCA_CHAT_SCRATCH_DIR'
    )
    expect(restrictedRun.sessions.get('s1')?.permissions?.visualsFolder).toBeUndefined()
    expect(restrictedRun.warn).toHaveBeenCalledWith(
      expect.stringContaining('does not grant write access'),
      expect.objectContaining({ scope: 'nativeChatVisuals.codex' })
    )

    const writableScratchServer = codexServer({
      default_permissions: 'my-dev',
      permissions: {
        'my-dev': {
          extends: ':workspace',
          filesystem: { '/scratch': 'write', '/work/.env': 'deny' }
        }
      }
    })
    const writableScratchRun = await openSession(writableScratchServer.connection, 'auto')

    expect(
      writableScratchServer.calls.find((call) => call.method === 'skills/extraRoots/set')?.params
    ).toEqual({ extraRoots: ['/skills'] })
    const writableStart = writableScratchServer.calls.find((call) => call.method === 'thread/start')
    expect(writableStart?.params?.config).toMatchObject({
      'shell_environment_policy.set.ORCA_CHAT_SCRATCH_DIR': '/scratch'
    })
    expect(writableScratchRun.sessions.get('s1')?.permissions?.visualsFolder).toBe('/scratch')
  })

  it('merges workspace_roots maps across extends with explicit false overrides, allows visuals when true, and rejects invalid shapes', async () => {
    const inheritedRootsConfig = {
      default_permissions: 'child',
      permissions: {
        parent: {
          extends: ':workspace',
          workspace_roots: { '/scratch': true, '/revoked': true }
        },
        child: {
          extends: 'parent',
          workspace_roots: { '/revoked': false }
        }
      }
    }
    const allowedServer = codexServer(inheritedRootsConfig)
    const allowedRun = await openSession(allowedServer.connection, 'auto')
    expect(allowedRun.sessions.get('s1')?.permissions?.visualsFolder).toBe('/scratch')
    expect(
      allowedServer.calls.find((call) => call.method === 'thread/start')?.params
    ).toMatchObject({
      permissions: 'child',
      config: {
        'permissions.__orca_ask_readonly': {
          extends: ':read-only',
          workspace_roots: { '/scratch': true, '/revoked': false }
        }
      }
    })

    // Child revoking parent's workspace_roots entry (even via relative spelling) degrades visuals.
    const revokedRootsServer = codexServer({
      default_permissions: 'child',
      permissions: {
        parent: {
          extends: ':workspace',
          workspace_roots: { '/scratch': true }
        },
        child: {
          extends: 'parent',
          workspace_roots: { '../scratch': false }
        }
      }
    })
    const revokedRun = await openSession(revokedRootsServer.connection, 'auto')
    expect(revokedRun.sessions.get('s1')?.permissions?.visualsFolder).toBeUndefined()

    // Array or non-boolean workspace_roots must fail closed in Ask mode.
    const arrayRootsServer = codexServer({
      default_permissions: 'bad-roots',
      permissions: { 'bad-roots': { extends: ':workspace', workspace_roots: ['/scratch'] } }
    })
    await expect(
      openSession(arrayRootsServer.connection, 'ask', { visuals: null })
    ).rejects.toThrow(/invalid workspace_roots/)
  })

  it('preserves keyed shell_environment_policy.filters and avoids mutating sibling roots on shared servers when degrading visuals', async () => {
    const keyedFiltersServer = codexServer({
      ...devConfig,
      shell_environment_policy: {
        inherit: 'all',
        filters: { 'FOO*': 'exclude', 'BAR*': 'include' }
      }
    })
    await openSession(keyedFiltersServer.connection, 'auto')
    const started = keyedFiltersServer.calls.find((call) => call.method === 'thread/start')
    expect(started?.params?.config).toMatchObject({
      'shell_environment_policy.filters.ORCA_CHAT_SCRATCH_DIR': 'exclude'
    })
    expect(started?.params?.config).not.toHaveProperty('shell_environment_policy.exclude')

    // Defense-in-depth: a degraded chat sharing a server keyed with visualsSkillsRoot must not wipe sibling roots.
    const sharedServer = codexServer(devConfig)
    noteCodexSharedServerSkillRoots(sharedServer.connection, ['/skills', '/linked'])
    await openSession(sharedServer.connection, 'auto', { linkedSkillsRoot: '/linked' })
    expect(sharedServer.calls.filter((call) => call.method === 'skills/extraRoots/set')).toEqual([])
  })

  it('preserves pending MCP app context and returns rejected (not unknown) when Ask preparation fails before turn/start', async () => {
    let failRead = false
    const server = codexServer({}, (method) => {
      if (method !== 'config/read') {
        return undefined
      }
      if (failRead) {
        throw new CodexAppServerTimeoutError('codex app-server config/read exceeded 2000ms')
      }
      return { config: devConfig, origins: {} }
    })
    const { sessions } = await openSession(server.connection, 'ask', { visuals: null })
    const session = sessions.get('s1')
    expect(session).toBeDefined()
    if (!session) {
      return
    }
    const mcpSessionId = 's1-mcp-context-test'
    setMcpAppModelContext(mcpSessionId, {
      itemId: 'item-1',
      server: 'demo',
      tool: 'view',
      text: 'pending state'
    })
    try {
      failRead = true
      const outcome = await dispatchCodexTurn(
        session,
        {
          sessionId: mcpSessionId,
          clientMessageId: 'msg-prep-timeout',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
          admitFreshInput: async (enqueue) => enqueue('ask', false)
        },
        1000
      )
      expect(outcome.state).toBe('rejected')
      expect(server.calls.filter((call) => call.method === 'turn/start')).toEqual([])
      expect(peekMcpAppModelContext(mcpSessionId)?.text).toContain('pending state')
    } finally {
      dropMcpAppModelContext(mcpSessionId)
    }
  })

  it('leaves full-access and own modes unchanged with zero extra config/read calls', async () => {
    const fullServer = codexServer(devConfig)
    await openSession(fullServer.connection, 'full-access', { visuals: null })
    expect(fullServer.calls.filter((call) => call.method === 'config/read')).toEqual([])
    expect(fullServer.calls.find((call) => call.method === 'thread/start')?.params).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access'
    })

    const ownServer = codexServer(devConfig)
    await openSession(ownServer.connection, 'own', { visuals: null })
    expect(ownServer.calls.filter((call) => call.method === 'config/read')).toEqual([])
    const ownStart = ownServer.calls.find((call) => call.method === 'thread/start')
    expect(ownStart?.params).not.toHaveProperty('sandbox')
    expect(ownStart?.params).not.toHaveProperty('permissions')
  })
})
