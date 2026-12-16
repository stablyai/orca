import { describe, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionAdmitFreshInput } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { analyzeCodexDefaultPermissionProfile } from '../launch/codex-structured-permission-profile'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  admitCodexTurnPermission,
  codexNativeResumeRequirement,
  codexPermissionRequiresAcquisition,
  codexTurnPermission,
  prepareCodexTurnPermission
} from './codex-structured-turn-permission'

function connectionWith(
  config: Record<string, unknown> | Error,
  requirements: Record<string, unknown> | null = null
) {
  const request = vi.fn(async (method: string) => {
    if (method === 'config/read') {
      if (config instanceof Error) {
        throw config
      }
      return { config }
    }
    if (method === 'configRequirements/read') {
      return { requirements }
    }
    return {}
  })
  return { request }
}

describe('codexTurnPermission', () => {
  // A managed policy that allows only auto_review rejects an explicit `user` reviewer on turn/start.
  it('leaves the reviewer to Codex in Full access', () => {
    const connection = { request: async () => ({}) }
    expect(codexTurnPermission({ connection }, 'full-access')).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
  })

  it('preserves an acquired permission profile on auto turns without sending sandboxPolicy', async () => {
    const connection = connectionWith({})
    const session = {
      connection,
      permissions: {
        acquiredMode: 'auto' as const,
        acquiredSandbox: {
          type: 'workspaceWrite' as const,
          writableRoots: [],
          networkAccess: true,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false
        },
        acquiredPermissionProfile: 'my-dev',
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }

    await prepareCodexTurnPermission(session, 'auto')
    expect(connection.request).not.toHaveBeenCalled()
    expect(codexPermissionRequiresAcquisition(session, 'auto')).toBe(false)
    expect(codexTurnPermission(session, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'my-dev'
    })
    expect(session.permissions.launchSandboxIntact).toBe(true)
  })

  it('uses an immutable derived ask snapshot for read-only profiles across Auto <-> Ask and only reports confirmed receipts', async () => {
    const roConfig = {
      default_permissions: 'my-ro',
      permissions: {
        'my-ro': { extends: ':read-only', filesystem: { '/work/.env': 'deny' } }
      }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: roConfig })
    expect(analyzed?.kind).toBe('read-only')
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    const installed = {
      id: analyzed.askPolicy.profileId,
      configKey: analyzed.askPolicy.configKey,
      signature: analyzed.askPolicy.signature
    }
    const autoStart: {
      connection: ReturnType<typeof connectionWith>
      permissions: NonNullable<CodexSession['permissions']>
    } = {
      connection: connectionWith(roConfig),
      permissions: {
        acquiredMode: 'auto',
        acquiredSandbox: { type: 'readOnly' },
        acquiredPermissionProfile: 'my-ro',
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        observedProfileSandboxes: new Map([['my-ro', { type: 'readOnly' }]]),
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(autoStart, 'ask')
    expect(codexTurnPermission(autoStart, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly'
    })
    // Auto open never received a receipt for __orca_ask_readonly, so Ask must not hard-report 'read-only'.
    expect(autoStart.permissions.preparedAsk).toEqual({
      kind: 'profile',
      permissions: '__orca_ask_readonly'
    })
    await prepareCodexTurnPermission(autoStart, 'auto')
    expect(codexTurnPermission(autoStart, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'my-ro'
    })

    const askStart: {
      connection: ReturnType<typeof connectionWith>
      permissions: NonNullable<CodexSession['permissions']>
    } = {
      connection: connectionWith(roConfig),
      permissions: {
        acquiredMode: 'ask',
        acquiredSandbox: { type: 'readOnly' },
        acquiredPermissionProfile: '__orca_ask_readonly',
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        observedProfileSandboxes: new Map([['__orca_ask_readonly', { type: 'readOnly' }]]),
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(askStart, 'auto')
    expect(codexTurnPermission(askStart, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'my-ro'
    })
    expect(askStart.permissions.launchSandboxIntact).toBe(false)
    await prepareCodexTurnPermission(askStart, 'ask')
    expect(codexTurnPermission(askStart, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly'
    })
    expect(askStart.permissions.preparedAsk).toEqual({
      kind: 'profile',
      permissions: '__orca_ask_readonly',
      reportedSandbox: { type: 'readOnly' }
    })
  })

  it('re-acquires on consecutive Ask turns when a read-only profile mutates to :workspace or default_permissions is removed', async () => {
    const initialRo = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':read-only' } }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: initialRo })
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    const installed = {
      id: analyzed.askPolicy.profileId,
      configKey: analyzed.askPolicy.configKey,
      signature: analyzed.askPolicy.signature
    }
    let currentConfig: Record<string, unknown> = initialRo
    const connection = {
      request: vi.fn(async (method: string) =>
        method === 'config/read'
          ? { config: currentConfig }
          : method === 'configRequirements/read'
            ? { requirements: null }
            : {}
      )
    }
    const session = {
      connection,
      permissions: {
        acquiredMode: 'ask' as const,
        acquiredSandbox: { type: 'readOnly' as const },
        acquiredPermissionProfile: installed.id,
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        observedProfileSandboxes: new Map([[installed.id, { type: 'readOnly' as const }]]),
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }

    // Unchanged config stays in-place on the immutable derived snapshot with confirmed receipt.
    await prepareCodexTurnPermission(session, 'ask')
    expect(codexPermissionRequiresAcquisition(session, 'ask')).toBe(false)
    expect(codexTurnPermission(session, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly'
    })

    // Mid-session edit changes demo from :read-only to :workspace -> must re-acquire even with launchSandboxIntact.
    currentConfig = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':workspace' } }
    }
    await prepareCodexTurnPermission(session, 'ask')
    expect(codexPermissionRequiresAcquisition(session, 'ask')).toBe(true)

    // Removing default_permissions mid-session -> must re-acquire to clear the old thread profile.
    currentConfig = {}
    await prepareCodexTurnPermission(session, 'ask')
    expect(codexPermissionRequiresAcquisition(session, 'ask')).toBe(true)
  })

  it('signals child replacement via codexNativeResumeRequirement when Ask preparation invalidates on drift or profile removal', async () => {
    const initialRo = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':read-only' } }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: initialRo })
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    let currentConfig: Record<string, unknown> = initialRo
    const connection = {
      request: vi.fn(async (method: string) =>
        method === 'config/read'
          ? { config: currentConfig }
          : method === 'configRequirements/read'
            ? { requirements: null }
            : {}
      )
    }
    const permissions: NonNullable<CodexSession['permissions']> = {
      acquiredMode: 'ask',
      acquiredSandbox: { type: 'readOnly' },
      acquiredPermissionProfile: analyzed.askPolicy.profileId,
      supportsPermissionProfiles: true,
      installedDerivedAsk: {
        id: analyzed.askPolicy.profileId,
        configKey: analyzed.askPolicy.configKey,
        signature: analyzed.askPolicy.signature
      },
      observedProfileSandboxes: new Map([[analyzed.askPolicy.profileId, { type: 'readOnly' }]]),
      launchSandboxIntact: true,
      cwd: '/work'
    }
    const fakeSession: Partial<CodexSession> = { permissions }
    const sessions = new Map<string, CodexSession>()
    // Read-only predicate only inspects session.permissions.
    Object.assign(sessions, {
      get: (id: string) => (id === 's1' ? fakeSession : undefined)
    })
    const requiresAcquisition = codexNativeResumeRequirement(sessions)

    await prepareCodexTurnPermission({ connection, permissions }, 'ask')
    expect(requiresAcquisition('s1', 'ask')).toBe(false)

    // Remove default_permissions -> Ask preparation invalidates and host must replace the child.
    currentConfig = {}
    await prepareCodexTurnPermission({ connection, permissions }, 'ask')
    expect(requiresAcquisition('s1', 'ask')).toBe(true)
  })

  it('routes Ask -> Auto config/read timeouts to re-acquisition while propagating real config errors', async () => {
    const timeoutSession = {
      connection: connectionWith(
        new CodexAppServerTimeoutError('codex app-server config/read exceeded 2000ms')
      ),
      permissions: {
        acquiredMode: 'ask' as const,
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(timeoutSession, 'auto')
    expect(codexPermissionRequiresAcquisition(timeoutSession, 'auto')).toBe(true)
  })

  it('does not loop on consecutive Ask turns when managed requirements exist and the derived snapshot is already active', async () => {
    const roConfig = {
      default_permissions: 'demo',
      permissions: { demo: { extends: ':read-only' } }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: roConfig })
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    const installed = {
      id: analyzed.askPolicy.profileId,
      configKey: analyzed.askPolicy.configKey,
      signature: analyzed.askPolicy.signature
    }
    const session = {
      connection: connectionWith(roConfig, { allowed_approval_policies: ['on-request'] }),
      permissions: {
        acquiredMode: 'ask' as const,
        acquiredSandbox: { type: 'readOnly' as const },
        acquiredPermissionProfile: installed.id,
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        observedProfileSandboxes: new Map([[installed.id, { type: 'readOnly' as const }]]),
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(session, 'ask')
    expect(codexPermissionRequiresAcquisition(session, 'ask')).toBe(false)
    expect(codexTurnPermission(session, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly'
    })
    expect(session.connection.request).not.toHaveBeenCalledWith(
      'configRequirements/read',
      expect.anything(),
      expect.anything()
    )
  })

  it('skips configRequirements/read on Ask fast paths and reads it only when activating a non-active derived profile', async () => {
    const devConfig = {
      default_permissions: 'my-dev',
      permissions: { 'my-dev': { extends: ':workspace', filesystem: { '/work/.env': 'deny' } } }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: devConfig })
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    const installed = {
      id: analyzed.askPolicy.profileId,
      configKey: analyzed.askPolicy.configKey,
      signature: analyzed.askPolicy.signature
    }
    const reqCount = (conn: ReturnType<typeof connectionWith>) =>
      conn.request.mock.calls.filter(([method]) => method === 'configRequirements/read').length

    // 1) No default_permissions
    const plain = {
      connection: connectionWith({}),
      permissions: { acquiredMode: 'auto' as const, launchSandboxIntact: true, cwd: '/work' }
    }
    await prepareCodexTurnPermission(plain, 'ask')
    expect(reqCount(plain.connection)).toBe(0)

    // 2) Unusable Ask profile
    const unusable = {
      connection: connectionWith({
        default_permissions: 'opaque',
        permissions: { opaque: { extends: ':workspace', credentials: { aws: true } } }
      }),
      permissions: { acquiredMode: 'auto' as const, launchSandboxIntact: true, cwd: '/work' }
    }
    await expect(prepareCodexTurnPermission(unusable, 'ask')).rejects.toThrow(
      /cannot be enforced read-only/
    )
    expect(reqCount(unusable.connection)).toBe(0)

    // 3) Unsupported permission profiles
    const unsupported = {
      connection: connectionWith(devConfig),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: false,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await expect(prepareCodexTurnPermission(unsupported, 'ask')).rejects.toThrow(
      /does not support permission profiles/
    )
    expect(reqCount(unsupported.connection)).toBe(0)

    // 4) Non-active derived snapshot with unknown profile support (supportsPermissionProfiles undefined)
    const unknownSupport = {
      connection: connectionWith(devConfig),
      permissions: {
        acquiredMode: 'auto' as const,
        installedDerivedAsk: installed,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(unknownSupport, 'ask')
    expect(codexPermissionRequiresAcquisition(unknownSupport, 'ask')).toBe(true)
    expect(reqCount(unknownSupport.connection)).toBe(0)

    // 5) Activating a non-active derived snapshot with confirmed profile support reads requirements lazily
    const activating = {
      connection: connectionWith(devConfig),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(activating, 'ask')
    expect(codexPermissionRequiresAcquisition(activating, 'ask')).toBe(false)
    expect(reqCount(activating.connection)).toBe(1)
  })

  it('inherits thread permissions on Auto turns when preserveThreadPermissionOnAuto is set, while legacy Auto still replays acquiredSandbox', async () => {
    const acquiredSandbox = {
      type: 'workspaceWrite' as const,
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false
    }
    const inherited = {
      connection: connectionWith({}),
      permissions: {
        acquiredMode: 'auto' as const,
        acquiredSandbox,
        preserveThreadPermissionOnAuto: true as const,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(inherited, 'auto')
    expect(codexPermissionRequiresAcquisition(inherited, 'auto')).toBe(false)
    expect(codexTurnPermission(inherited, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review'
    })

    const legacy = {
      connection: connectionWith({}),
      permissions: {
        acquiredMode: 'auto' as const,
        acquiredSandbox,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(legacy, 'auto')
    expect(codexTurnPermission(legacy, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: acquiredSandbox
    })
  })

  it('reuses a pre-seeded derived ask profile across Auto -> Ask -> Auto and requires re-acquisition if config drifts', async () => {
    const devConfig = {
      default_permissions: 'my-dev',
      permissions: {
        'my-dev': {
          extends: ':workspace',
          filesystem: { '/work/.env': 'deny' },
          network: { enabled: true, allow_local_binding: true }
        }
      }
    }
    const analyzed = analyzeCodexDefaultPermissionProfile({ config: devConfig })
    expect(analyzed?.askPolicy.kind).toBe('derived')
    if (!analyzed || analyzed.askPolicy.kind !== 'derived') {
      return
    }
    const installed = {
      id: analyzed.askPolicy.profileId,
      configKey: analyzed.askPolicy.configKey,
      signature: analyzed.askPolicy.signature
    }
    const session = {
      connection: connectionWith(devConfig),
      permissions: {
        acquiredMode: 'auto' as const,
        acquiredSandbox: {
          type: 'workspaceWrite' as const,
          writableRoots: [],
          networkAccess: true,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false
        },
        acquiredPermissionProfile: 'my-dev',
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }

    await prepareCodexTurnPermission(session, 'ask')
    expect(codexPermissionRequiresAcquisition(session, 'ask')).toBe(false)
    expect(codexTurnPermission(session, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: '__orca_ask_readonly'
    })

    // Drift in config.toml invalidates the installed derived profile signature -> requires re-acquire.
    const drifted = {
      connection: connectionWith({
        default_permissions: 'my-dev',
        permissions: {
          'my-dev': {
            extends: ':workspace',
            filesystem: { '/work/.env': 'deny', '/work/secrets': 'deny' }
          }
        }
      }),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: true,
        installedDerivedAsk: installed,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(drifted, 'ask')
    expect(codexPermissionRequiresAcquisition(drifted, 'ask')).toBe(true)
  })

  it('refuses Ask switch when custom default_permissions cannot be safely made read-only', async () => {
    const session = {
      connection: connectionWith({
        default_permissions: 'opaque-profile',
        permissions: {
          'opaque-profile': { extends: ':workspace', credentials: { aws: true } }
        }
      }),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await expect(prepareCodexTurnPermission(session, 'ask')).rejects.toThrow(
      /cannot be enforced read-only in Ask mode/
    )
  })

  it('propagates real config/read errors instead of silently falling back to legacy sandbox', async () => {
    const configError = new CodexAppServerRequestError(
      'config/read',
      -32603,
      'codex app-server config/read failed: default_permissions requires a `[permissions]` table'
    )
    const session = {
      connection: connectionWith(configError),
      permissions: {
        acquiredMode: 'ask' as const,
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await expect(prepareCodexTurnPermission(session, 'auto')).rejects.toThrow(/config\/read failed/)

    const oldCliSession = {
      connection: connectionWith(
        new CodexAppServerUnsupportedError('codex app-server does not support config/read')
      ),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: false,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(oldCliSession, 'ask')
    expect(codexTurnPermission(oldCliSession, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly' }
    })
  })

  it('falls back to legacy workspaceWrite when the server rejected permissions at launch', async () => {
    const connection = connectionWith({
      default_permissions: 'my-dev',
      sandbox_workspace_write: { writable_roots: ['/extra'], network_access: true }
    })
    const session = {
      connection,
      permissions: {
        acquiredMode: 'ask' as const,
        supportsPermissionProfiles: false,
        launchSandboxIntact: true,
        cwd: '/work',
        visualsFolder: '/scratch'
      }
    }

    await prepareCodexTurnPermission(session, 'auto', undefined, 'darwin')
    expect(codexPermissionRequiresAcquisition(session, 'auto')).toBe(false)
    expect(codexTurnPermission(session, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: ['/extra', '/scratch'],
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false
      }
    })
  })

  it('fails closed for Ask when a named profile is configured and supportsPermissionProfiles is false, while keeping unconfigured Ask on legacy readOnly', async () => {
    const namedSession = {
      connection: connectionWith({
        default_permissions: 'my-dev',
        permissions: {
          'my-dev': { extends: ':workspace', filesystem: { '/work/.env': 'deny' } }
        }
      }),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: false,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await expect(prepareCodexTurnPermission(namedSession, 'ask')).rejects.toThrow(
      /does not support permission profiles/
    )

    const plainSession = {
      connection: connectionWith({}),
      permissions: {
        acquiredMode: 'auto' as const,
        supportsPermissionProfiles: false,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(plainSession, 'ask')
    expect(codexTurnPermission(plainSession, 'ask')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly' }
    })
  })

  it('requires re-acquisition for legacy auto on win32 while still allowing named profiles', async () => {
    const legacySession = {
      connection: connectionWith({ sandbox_workspace_write: { writable_roots: ['/extra'] } }),
      permissions: {
        acquiredMode: 'ask' as const,
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(legacySession, 'auto', undefined, 'win32')
    expect(codexPermissionRequiresAcquisition(legacySession, 'auto')).toBe(true)

    const profileSession = {
      connection: connectionWith({
        default_permissions: 'my-dev',
        permissions: { 'my-dev': { extends: ':workspace' } }
      }),
      permissions: {
        acquiredMode: 'ask' as const,
        supportsPermissionProfiles: true,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }
    await prepareCodexTurnPermission(profileSession, 'auto', undefined, 'win32')
    expect(codexPermissionRequiresAcquisition(profileSession, 'auto')).toBe(false)
    expect(codexTurnPermission(profileSession, 'auto')).toEqual({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'my-dev'
    })
  })

  it('requires re-acquisition when default_permissions is configured on a server with unknown profile support', async () => {
    const connection = connectionWith({
      default_permissions: 'my-dev',
      permissions: { 'my-dev': { extends: ':workspace' } }
    })
    const session = {
      connection,
      permissions: {
        acquiredMode: 'ask' as const,
        launchSandboxIntact: true,
        cwd: '/work'
      }
    }

    await prepareCodexTurnPermission(session, 'auto')
    expect(codexPermissionRequiresAcquisition(session, 'auto')).toBe(true)
  })

  it.each([':workspace', ':read-only', ':danger-full-access'])(
    'ignores built-in default_permissions %s in auto and ask modes and keeps legacy policies',
    async (builtin) => {
      const connection = connectionWith({
        default_permissions: builtin,
        sandbox_workspace_write: { writable_roots: ['/owner'] }
      })
      const session = {
        connection,
        permissions: {
          acquiredMode: 'ask' as const,
          supportsPermissionProfiles: true,
          launchSandboxIntact: true,
          cwd: '/work'
        }
      }

      await prepareCodexTurnPermission(session, 'auto', undefined, 'darwin')
      expect(codexTurnPermission(session, 'auto')).toEqual({
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: ['/owner'],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false
        }
      })

      await prepareCodexTurnPermission(session, 'ask')
      expect(codexTurnPermission(session, 'ask')).toEqual({
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly' }
      })
    }
  )

  it('leaves policy empty in own mode', () => {
    const connection = connectionWith({ default_permissions: 'my-dev' })
    expect(codexTurnPermission({ connection }, 'own')).toEqual({})
  })
})

describe('admitCodexTurnPermission', () => {
  /** Admits one send the chat asked to run in `chosen`; returns what turn/start would carry. */
  async function admit(
    session: Parameters<typeof admitCodexTurnPermission>[0],
    chosen: AgentChatPermissionChoice
  ) {
    const sent: { permission?: ReturnType<typeof codexTurnPermission>; mode?: unknown } = {}
    const write: Parameters<typeof admitCodexTurnPermission>[2] = (permission, _body, mode) => {
      Object.assign(sent, { permission, mode })
      return { kind: 'sent', response: Promise.resolve('started') }
    }
    const admitFreshInput: StructuredAgentSessionAdmitFreshInput = async (enqueue) =>
      enqueue(chosen, false)
    await expect(admitCodexTurnPermission(session, admitFreshInput, write)).resolves.toBe('started')
    return sent
  }

  it.each(['auto', 'full-access', 'own'] as const)(
    'starts a look-around’s turn asking when its chat chose %s',
    async (chosen) => {
      // No config reads: preparing Auto's sandbox would be a request this connection refuses.
      const request = vi.fn(() => Promise.reject(new Error('no request expected')))
      const session = {
        readOnly: 'look-around' as const,
        connection: { request },
        permissions: { acquiredMode: 'ask' as const, launchSandboxIntact: true, cwd: '/work' }
      }
      await expect(admit(session, chosen)).resolves.toEqual({
        permission: {
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandboxPolicy: { type: 'readOnly' }
        },
        mode: 'ask'
      })
      expect(request).not.toHaveBeenCalled()
    }
  )

  it('keeps an ordinary chat’s Full access', async () => {
    const session = {
      connection: { request: async () => ({}) },
      permissions: { acquiredMode: 'ask' as const, launchSandboxIntact: true, cwd: '/work' }
    }
    await expect(admit(session, 'full-access')).resolves.toEqual({
      permission: { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } },
      mode: 'full-access'
    })
  })
})
