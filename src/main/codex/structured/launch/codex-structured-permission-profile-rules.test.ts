import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { codexSharedServerSpec } from '../../app-server/shared-servers/codex-shared-server-key'
import {
  sendCodexLeaseRequest,
  suppressCodexLeaseEnvKeys,
  type CodexLeaseRequestOwner
} from '../../app-server/shared-servers/codex-shared-server-lease-requests'
import { codexConnectionOpener } from '../acquisition/codex-structured-connection-opener'
import { isPathWritableByCodexPermissionProfile } from './codex-structured-permission-paths'
import {
  analyzeCodexDefaultPermissionProfile,
  isRecord
} from './codex-structured-permission-profile'
import { isCodexPermissionsParamUnsupportedError } from './codex-structured-permission-protocol'

describe('Codex permission profile rules, paths, and shared-server isolation', () => {
  it('preserves __proto__, constructor, and toString deny rules across JSON.parse -> inherited derive -> JSON.stringify round-trip', () => {
    const rawJson = JSON.stringify({
      config: {
        default_permissions: 'proto-child',
        permissions: {
          'proto-parent': {
            extends: ':workspace',
            filesystem: {
              ':workspace_roots': { __placeholder_parent__: true }
            }
          },
          'proto-child': {
            extends: 'proto-parent',
            filesystem: {
              ':workspace_roots': { __placeholder_child__: true }
            }
          }
        }
      }
    })
      .replace(
        '{"__placeholder_parent__":true}',
        '{"__proto__":"deny","constructor":"deny","toString":"deny"}'
      )
      .replace(
        '":workspace_roots":{"__placeholder_child__":true}',
        '"__proto__":"deny","constructor":"deny","toString":"deny",":workspace_roots":{"extra":"deny"}'
      )
    const parsed: unknown = JSON.parse(rawJson)
    const analysis = analyzeCodexDefaultPermissionProfile(parsed)
    expect(analysis?.askPolicy.kind).toBe('derived')
    if (!analysis || analysis.askPolicy.kind !== 'derived') {
      return
    }
    const serialized = JSON.stringify(analysis.askPolicy.configValue)
    expect(serialized).toContain('"__proto__":"deny"')
    expect(serialized).toContain('"constructor":"deny"')
    expect(serialized).toContain('"toString":"deny"')
    const roundTripped: unknown = JSON.parse(serialized)
    expect(isRecord(roundTripped) && isRecord(roundTripped.filesystem)).toBe(true)
    if (!isRecord(roundTripped) || !isRecord(roundTripped.filesystem)) {
      return
    }
    const fsRules = roundTripped.filesystem
    expect(Object.hasOwn(fsRules, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(fsRules, '__proto__')?.value).toBe('deny')
    expect(Object.hasOwn(fsRules, 'constructor')).toBe(true)
    expect(Object.hasOwn(fsRules, 'toString')).toBe(true)
    const wsSub = fsRules[':workspace_roots']
    expect(isRecord(wsSub)).toBe(true)
    if (!isRecord(wsSub)) {
      return
    }
    expect(Object.hasOwn(wsSub, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(wsSub, '__proto__')?.value).toBe('deny')
    expect(wsSub['constructor']).toBe('deny')
    expect(wsSub['toString']).toBe('deny')
    expect(wsSub['extra']).toBe('deny')
  })

  it('discards parent scalar filesystem rule when replaced by child table and normalizes network.domains case', () => {
    const analysis = analyzeCodexDefaultPermissionProfile({
      config: {
        default_permissions: 'child',
        permissions: {
          parent: {
            extends: ':workspace',
            filesystem: { '/shared': 'write', '/kept': 'write' },
            network: { enabled: true, domains: { 'EXAMPLE.test': 'deny', 'KEEP.org': 'deny' } }
          },
          child: {
            extends: 'parent',
            filesystem: {
              '/shared': { sub: 'read' },
              '/kept': { '.': 'write', nested: 'deny' }
            },
            network: { domains: { 'example.test': 'allow' } }
          }
        }
      }
    })
    expect(analysis?.askPolicy.kind).toBe('derived')
    if (!analysis || analysis.askPolicy.kind !== 'derived') {
      return
    }
    expect(analysis.askPolicy.configValue).toEqual({
      extends: ':read-only',
      filesystem: {
        '/shared': { sub: 'read' },
        '/kept': { '.': 'read', nested: 'deny' }
      },
      network: {
        enabled: true,
        domains: { 'example.test': 'allow', 'keep.org': 'deny' }
      }
    })
  })

  it('matches only exact permissions field name in fallback error detection and honors /** subtree grants and deny globs', () => {
    const exactBacktick = new CodexAppServerRequestError(
      'thread/start',
      -32602,
      'Invalid params: unknown field `permissions`'
    )
    const exactSingle = new CodexAppServerRequestError(
      'thread/resume',
      -32602,
      "Invalid params: unknown field 'permissions'"
    )
    const prefixed = new CodexAppServerRequestError(
      'thread/start',
      -32602,
      "Invalid params: unknown field 'permissionsExtra'"
    )
    const underscored = new CodexAppServerRequestError(
      'thread/start',
      -32602,
      'Invalid params: unknown field permissions_extra'
    )
    expect(isCodexPermissionsParamUnsupportedError(exactBacktick)).toBe(true)
    expect(isCodexPermissionsParamUnsupportedError(exactSingle)).toBe(true)
    expect(isCodexPermissionsParamUnsupportedError(prefixed)).toBe(false)
    expect(isCodexPermissionsParamUnsupportedError(underscored)).toBe(false)

    const subtreeWrite = {
      config: {
        permissions: {
          p: {
            extends: ':read-only',
            filesystem: { '/scratch/**': 'write', '/work/**/*.env': 'deny' }
          }
        }
      }
    }
    expect(isPathWritableByCodexPermissionProfile(subtreeWrite, 'p', '/scratch', '/work')).toBe(
      true
    )

    const vetoedSubtree = {
      config: {
        permissions: {
          p: {
            extends: ':read-only',
            filesystem: { '/scratch/**': 'write', '/scratch/*.html': 'deny' }
          }
        }
      }
    }
    expect(isPathWritableByCodexPermissionProfile(vetoedSubtree, 'p', '/scratch', '/work')).toBe(
      false
    )

    const broadDenyGlob = {
      config: {
        permissions: {
          p: {
            extends: ':read-only',
            filesystem: { '/scratch': 'write', ':root': { '**/*.secret': 'deny' } }
          }
        }
      }
    }
    expect(isPathWritableByCodexPermissionProfile(broadDenyGlob, 'p', '/scratch', '/work')).toBe(
      false
    )

    // Absolute root glob /**/*.html must anchor at "/" rather than cwd ("/work") and veto /scratch.
    const rootAbsoluteDenyGlob = {
      config: {
        permissions: {
          p: {
            extends: ':read-only',
            filesystem: { '/scratch': 'write', '/**/*.html': 'deny' }
          }
        }
      }
    }
    expect(
      isPathWritableByCodexPermissionProfile(rootAbsoluteDenyGlob, 'p', '/scratch', '/work')
    ).toBe(false)

    // Directory names starting with ".." (such as "..drafts") inside /scratch are still covered by /scratch.
    expect(
      isPathWritableByCodexPermissionProfile(subtreeWrite, 'p', '/scratch/..drafts', '/work')
    ).toBe(true)
    expect(
      isPathWritableByCodexPermissionProfile(subtreeWrite, 'p', '/scratch-other', '/work')
    ).toBe(false)
  })

  it('suppresses ORCA_CHAT_SCRATCH_DIR on degraded shared leases and keeps pooled skillRoots consistent across Ask and Auto', async () => {
    const sentParams: Record<string, unknown>[] = []
    const owner: CodexLeaseRequestOwner = {
      id: 'lease-1',
      chatEnv: { ORCA_CHAT_SCRATCH_DIR: '/scratch', ORCA_AGENT_SESSION_ID: 's1' },
      open: true,
      handedOff: false,
      host: {
        pid: 1,
        closed: false,
        connection: {
          pid: 1,
          closed: false,
          request: vi.fn(async (_method, params) => {
            if (params) {
              sentParams.push(params)
            }
            return { thread: { id: 't-shared' } }
          }),
          notify: vi.fn(),
          respond: vi.fn(() => true),
          respondWithError: vi.fn(),
          close: vi.fn(async () => true)
        },
        router: { openSettled: vi.fn(), heldByOther: vi.fn(() => false), unclaim: vi.fn() },
        threadReleased: vi.fn(async () => {}),
        watchUnanswered: vi.fn(),
        trackTurnStart: vi.fn(),
        noteTurnStarted: vi.fn(),
        turnsChanged: vi.fn(),
        backlog: vi.fn(),
        refuse: vi.fn(),
        hasRunningTurn: vi.fn(() => false),
        claim: vi.fn(),
        abandon: vi.fn(async () => true),
        answer: vi.fn(() => true),
        release: vi.fn(async () => ({ writerStopped: true, workloadGone: true })),
        releaseMayProve: vi.fn(async () => {}),
        afterReap: vi.fn(async () => {}),
        workloadVerdict: vi.fn(() => 'exited' as const)
      },
      pendingOpens: new Set(),
      outstanding: new Set(),
      threads: new Set(),
      resumedThreads: new Set(),
      claim: vi.fn(),
      heldByOther: vi.fn(() => false),
      unclaim: vi.fn(),
      noteWaiting: vi.fn(),
      abandon: vi.fn()
    }
    suppressCodexLeaseEnvKeys(owner, ['ORCA_CHAT_SCRATCH_DIR'])
    await sendCodexLeaseRequest(owner, 'thread/start', { cwd: '/work' }, {})
    expect(sentParams[0]?.config).not.toHaveProperty(
      'shell_environment_policy.set.ORCA_CHAT_SCRATCH_DIR'
    )
    expect(sentParams[0]?.config).toMatchObject({
      'shell_environment_policy.set.ORCA_AGENT_SESSION_ID': 's1',
      'shell_environment_policy.set.ORCA_CODEX_SHARED_LEASE': 'lease-1'
    })

    // Non-degraded lease preserves ORCA_CHAT_SCRATCH_DIR.
    const cleanOwner: CodexLeaseRequestOwner = { ...owner, id: 'lease-2' }
    await sendCodexLeaseRequest(cleanOwner, 'thread/start', { cwd: '/work' }, {})
    expect(sentParams[1]?.config).toMatchObject({
      'shell_environment_policy.set.ORCA_CHAT_SCRATCH_DIR': '/scratch',
      'shell_environment_policy.set.ORCA_CODEX_SHARED_LEASE': 'lease-2'
    })

    // Pooled Ask omits visualsSkillsRoot while Auto isolates via scoped launch when custom default_permissions exists.
    const tmpRoot = mkdtempSync(path.join(tmpdir(), 'orca-codex-pool-roots-'))
    try {
      writeFileSync(path.join(tmpRoot, 'config.toml'), 'default_permissions = "my-dev"\n')
      const captured: {
        launch: Parameters<typeof codexSharedServerSpec>[0]
        skillRoots: readonly string[]
      }[] = []
      const pool = {
        open: vi.fn(async (launch, _handlers, options) => {
          captured.push({ launch, skillRoots: options.skillRoots })
          return owner.host.connection
        })
      }
      const baseLaunch = {
        visuals: {
          folder: '/scratch',
          skill: { skillsRoot: '/visuals-skills', pluginDir: '/plugin' }
        },
        linkedSkillsRoot: '/linked-skills',
        cwd: tmpRoot,
        codexHome: tmpRoot
      }
      const askOpen = codexConnectionOpener(
        { sharedServers: () => true },
        'chat-ask',
        { ...baseLaunch, permissionPolicy: codexStructuredPermissionPolicy('ask') },
        {},
        'linux',
        () => pool
      )
      await askOpen(
        { command: 'codex', args: ['app-server'], cwd: tmpRoot, env: { CODEX_HOME: tmpRoot } },
        {}
      )
      expect(captured[0]?.skillRoots).toEqual(['/linked-skills'])

      const autoOpen = codexConnectionOpener(
        { sharedServers: () => true },
        'chat-auto',
        { ...baseLaunch, permissionPolicy: codexStructuredPermissionPolicy('auto') },
        {},
        'linux',
        () => pool
      )
      await autoOpen(
        { command: 'codex', args: ['app-server'], cwd: tmpRoot, env: { CODEX_HOME: tmpRoot } },
        {}
      )
      expect(captured[1]?.skillRoots).toEqual(['/visuals-skills', '/linked-skills'])
      const unscopedLaunch = { ...captured[1].launch }
      const unscopedSpec1 = await codexSharedServerSpec(
        unscopedLaunch,
        captured[1].skillRoots,
        '0.177.4'
      )
      const unscopedSpec2 = await codexSharedServerSpec(
        { ...unscopedLaunch },
        captured[1].skillRoots,
        '0.177.4'
      )
      const scopedSpec = await codexSharedServerSpec(
        captured[1].launch,
        captured[1].skillRoots,
        '0.177.4'
      )
      expect(unscopedSpec1.key).toBe(unscopedSpec2.key)
      expect(scopedSpec.key).not.toBe(unscopedSpec1.key)

      // Bare unquoted CLI override `-c default_permissions=my-dev` works identically to quoted TOML.
      const bareTmp = mkdtempSync(path.join(tmpdir(), 'orca-codex-bare-cli-'))
      try {
        const bareAskOpen = codexConnectionOpener(
          { sharedServers: () => true },
          'chat-ask-bare',
          {
            ...baseLaunch,
            cwd: bareTmp,
            codexHome: bareTmp,
            permissionPolicy: codexStructuredPermissionPolicy('ask')
          },
          {},
          'linux',
          () => pool
        )
        await bareAskOpen(
          {
            command: 'codex',
            args: ['-c', 'default_permissions=my-dev', 'app-server'],
            cwd: bareTmp,
            env: { CODEX_HOME: bareTmp }
          },
          {}
        )
        expect(captured[2]?.skillRoots).toEqual(['/linked-skills'])
      } finally {
        rmSync(bareTmp, { recursive: true, force: true })
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
