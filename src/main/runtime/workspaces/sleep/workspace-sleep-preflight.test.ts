import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type {
  WorkspaceSleepNotice,
  WorkspaceSleepTarget
} from '#shared/workspace/lifecycle/workspace-sleep'
import { ephemeralVmFailure } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { Store } from '../../../persistence/loading-store/store'
import { resolveRuntimeRecipeContextAsync } from '../../../ephemeral-vm/runtime-recipe-context'
import { beforeSuspendEphemeralVmWorkspace } from '../../../ephemeral-vm/workspace-before-suspend'
import {
  reportClientUnsavedEditors,
  type ClientUnsavedEditorsRuntime
} from '../../../workspaces/cleanup/workspace-cleanup-client-unsaved-editors'
import {
  clearRuntimeEnvironmentContactLoss,
  noteRuntimeEnvironmentSharedControlContact,
  RUNTIME_CONTACT_LOST_AFTER_MS
} from '../../environments/status/runtime-environment-contact-loss'
import { sleepWorkspace, type WorkspaceSleepDeps } from './workspace-sleep-execution'
import { hasHostWorkspaceUnsavedEdits } from './workspace-sleep-preflight'
import { WorkspaceSleepCoordinator, type WorkspaceSleepRuntime } from './workspace-sleep-runtime'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'

const WS = 'repo-1::/work'
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await removeTempDirs(tempDirs.splice(0))
})

function createHarness(
  overrides: Partial<WorkspaceSleepDeps> = {},
  targetOverrides: Partial<WorkspaceSleepTarget> = {}
) {
  const events: string[] = []
  const notices: WorkspaceSleepNotice[] = []
  const target: WorkspaceSleepTarget = {
    worktreeId: WS,
    terminalHost: { kind: 'self' },
    chatHosts: [{ kind: 'self' }],
    ...targetOverrides
  }
  const deps: WorkspaceSleepDeps = {
    notify: (notice) => {
      notices.push(notice)
      events.push(`notify:${notice.phase}`)
    },
    sleepOwnTerminals: vi.fn(async (): Promise<RuntimeWorktreeTerminalSleepResult> => {
      events.push('stop-terminals')
      return { stopped: 1, stoppedPtyIds: ['pty-1'], livePtyIds: [], postStopVerified: true }
    }),
    callEnvironment: () => async (method) => {
      events.push(`env:${method}`)
      if (method === 'session.tabs.list') {
        return { tabs: [] }
      }
      return { stopped: 1, stoppedPtyIds: ['pty-1'], livePtyIds: [], postStopVerified: true }
    },
    stopOwnChats: vi.fn(async () => {
      events.push('stop-chats')
      return { stoppedSessionIds: ['chat-1'] }
    }),
    vmWakeSettled: async () => {},
    suspendVm: vi.fn(async () => {
      events.push('suspend-vm')
    }),
    ownRecords: () => [],
    watchReopen: () => () => false,
    ...overrides
  }
  return { events, notices, target, deps }
}

function batchGate() {
  let settled = false
  let resolve!: () => void
  const batchChatsSettled = new Promise<void>((res) => {
    resolve = res
  })
  return {
    chatsSettled: () => {
      settled = true
      resolve()
    },
    batchChatsSettled,
    wasSettled: () => settled
  }
}

describe('workspace sleep pre-stop active work and recipe preflight guards', () => {
  it('blocks sleep before stopping terminals, Chat, or VM when an active Chat turn is running', async () => {
    const { events, target, deps } = createHarness({
      hasActiveLocalChat: async () => true,
      beforeSuspendVm: vi.fn(async () => {
        events.push('before-suspend')
        return { ok: true as const, skipped: false }
      })
    })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('sleepActiveChat')
    expect(outcome.failure).toBe(
      'Active Chat is still running in this workspace. Finish or stop it before sleeping.'
    )
    expect(events).toEqual([])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
    expect(batch.wasSettled()).toBe(true)
  })

  it('blocks sleep before preflight, terminals, Chat, or VM when workspace has unsaved edits', async () => {
    const beforeSuspendVm = vi.fn(async () => ({ ok: true as const, skipped: false }))
    const { events, target, deps } = createHarness({ beforeSuspendVm }, { hasUnsavedEdits: true })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('sleepUnsavedEdits')
    expect(outcome.failure).toBe(
      'This workspace has unsaved edits. Save or discard them before sleeping.'
    )
    expect(events).toEqual([])
    expect(beforeSuspendVm).not.toHaveBeenCalled()
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
    expect(batch.wasSettled()).toBe(true)
  })

  it('blocks sleep before stopping anything when recipe beforeSuspend refuses with a reason', async () => {
    const { events, target, deps } = createHarness({
      hasActiveLocalChat: async () => false,
      beforeSuspendVm: async () => {
        events.push('before-suspend')
        return {
          ok: false as const,
          skipped: false as const,
          ...ephemeralVmFailure('beforeSuspendRefused', {
            reason: 'Long-running foreground build in progress'
          })
        }
      }
    })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('beforeSuspendRefused')
    expect(outcome.failure).toBe(
      'Before-suspend check refused sleep: Long-running foreground build in progress'
    )
    expect(events).toEqual(['before-suspend'])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
    expect(batch.wasSettled()).toBe(true)
  })

  it('blocks sleep before stopping anything when recipe beforeSuspend times out', async () => {
    const { events, target, deps } = createHarness({
      hasActiveLocalChat: async () => false,
      beforeSuspendVm: async () => {
        events.push('before-suspend')
        return {
          ok: false as const,
          skipped: false as const,
          ...ephemeralVmFailure('beforeSuspendTimedOut', { timeout: '30s', timeoutSeconds: 30 })
        }
      }
    })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('beforeSuspendTimedOut')
    expect(outcome.failure).toBe(
      'The recipe beforeSuspend check did not finish within 30s, so Orca kept the workspace running.'
    )
    expect(events).toEqual(['before-suspend'])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })

  it('proceeds to stop terminals, Chat, and suspend VM when active checks and beforeSuspend pass', async () => {
    const { events, target, deps } = createHarness({
      hasActiveLocalChat: async () => false,
      beforeSuspendVm: async () => {
        events.push('before-suspend')
        return { ok: true as const, skipped: false }
      }
    })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failure).toBeUndefined()
    expect(events).toEqual([
      'before-suspend',
      'notify:started',
      'stop-terminals',
      'stop-chats',
      'suspend-vm',
      'notify:ended'
    ])
  })

  it('aborts sleep if a Chat turn starts while recipe beforeSuspend is running', async () => {
    let chatActive = false
    const { events, target, deps } = createHarness({
      hasActiveLocalChat: async () => chatActive,
      beforeSuspendVm: async () => {
        events.push('before-suspend')
        chatActive = true
        return { ok: true as const, skipped: false }
      }
    })
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('sleepActiveChat')
    expect(events).toEqual(['before-suspend'])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })

  it('blocks sleep when a paired environment reports an active Chat tab', async () => {
    const { events, target, deps } = createHarness(
      {
        callEnvironment: () => async (method) => {
          events.push(`env:${method}`)
          if (method === 'session.tabs.list') {
            return {
              tabs: [
                {
                  type: 'agent-session',
                  id: 'tab-1',
                  sessionId: 'chat-1',
                  chatStatus: { state: 'working' }
                }
              ]
            }
          }
          return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
        }
      },
      {
        terminalHost: { kind: 'environment', environmentId: 'vm-env-1' },
        chatHosts: [{ kind: 'environment', environmentId: 'vm-env-1' }]
      }
    )
    const batch = batchGate()

    const outcome = await sleepWorkspace(deps, target, true, batch, () => false)

    expect(outcome.failureCode).toBe('sleepActiveChat')
    expect(events).toEqual(['env:session.tabs.list'])
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })

  it('refuses direct suspendVm before calling platform.suspendVm when beforeSuspend refuses', async () => {
    const suspendVm = vi.fn(async () => {})
    const lifecycle = new WorkspaceLifecycleQueue()
    const platform: WorkspaceSleepPlatform = {
      callEnvironment: async () => ({
        id: 'rpc',
        ok: true,
        result: { tabs: [] },
        _meta: { runtimeId: 'env-1' }
      }),
      ownsVm: () => true,
      beforeSuspendVm: async () => ({
        ok: false as const,
        skipped: false as const,
        ...ephemeralVmFailure('beforeSuspendRefused', { reason: 'Server task running' })
      }),
      suspendVm,
      acceptWake: () => ({ sshHeld: false, sshUserDisconnects: 0 }),
      resumeVm: async () => null
    }
    const runtime: WorkspaceSleepRuntime = {
      parts: {
        chatHost: {
          ensureStructuredAgentSessionHost: () => Promise.reject(new Error('no chat host'))
        },
        catalog: {
          listRepos: () => [],
          showManagedWorktree: async () => ({ id: WS, repoId: 'repo-1' })
        },
        queries: { listTerminals: async () => [] },
        workspaces: {
          notifyWorkspaceSleep: () => {},
          workspaceLifecycle: lifecycle,
          workspaceSleepPlatform: platform
        }
      }
    }
    const coordinator = new WorkspaceSleepCoordinator(runtime, {
      restoredPanes: { ensureRestoredPaneStarted: async () => null },
      stops: {
        sleepTerminalsForWorktree: async () => ({
          stopped: 0,
          stoppedPtyIds: [],
          livePtyIds: [],
          postStopVerified: true
        })
      },
      resume: {
        wakeRecordsForWorktree: () => [],
        resumeSleptWorkspaceAgents: async () => {},
        wakeWindowHibernatedAgents: () => {}
      }
    })

    await expect(coordinator.suspendVm(WS)).rejects.toThrow(
      'Before-suspend check refused sleep: Server task running'
    )
    expect(suspendVm).not.toHaveBeenCalled()
    expect(coordinator.vmState(WS, false)).toBe('up')
  })

  it('keeps backward compatibility for recipes without beforeSuspend: still enforces active Chat and sleeps when idle', async () => {
    const blocked = createHarness({
      hasActiveLocalChat: async () => true,
      beforeSuspendVm: async () => ({ ok: true as const, skipped: true })
    })
    const blockedOutcome = await sleepWorkspace(
      blocked.deps,
      blocked.target,
      true,
      batchGate(),
      () => false
    )
    expect(blockedOutcome.failureCode).toBe('sleepActiveChat')
    expect(blocked.events).toEqual([])

    const idle = createHarness({
      hasActiveLocalChat: async () => false,
      beforeSuspendVm: async () => ({ ok: true as const, skipped: true })
    })
    const idleOutcome = await sleepWorkspace(idle.deps, idle.target, true, batchGate(), () => false)
    expect(idleOutcome.failure).toBeUndefined()
    expect(idle.events).toEqual([
      'notify:started',
      'stop-terminals',
      'stop-chats',
      'suspend-vm',
      'notify:ended'
    ])
  })

  it('skips suspending a shared VM when a sibling workspace on the same host was refused', async () => {
    const envTarget: WorkspaceSleepTarget = {
      worktreeId: WS,
      terminalHost: { kind: 'environment', environmentId: 'vm-env-1' },
      chatHosts: [{ kind: 'environment', environmentId: 'vm-env-1' }]
    }
    const { events, deps } = createHarness({}, envTarget)
    const batch = {
      ...batchGate(),
      isHostRefused: (host: WorkspaceSleepTarget['terminalHost']) =>
        host.kind === 'environment' && host.environmentId === 'vm-env-1'
    }

    const outcome = await sleepWorkspace(deps, envTarget, true, batch, () => false)

    expect(outcome.failure).toBeUndefined()
    expect(deps.suspendVm).not.toHaveBeenCalled()
    expect(events).toContain('env:terminal.sleep')
  })

  it('rechecks local active Chat after remote probes settle so a turn started during the remote wait blocks sleep', async () => {
    let localChatActive = false
    const { events, target, deps } = createHarness(
      {
        hasActiveLocalChat: async () => localChatActive,
        callEnvironment: () => async (method) => {
          events.push(`env:${method}`)
          if (method === 'session.tabs.list') {
            localChatActive = true
            return { tabs: [] }
          }
          return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
        }
      },
      {
        terminalHost: { kind: 'environment', environmentId: 'vm-env-1' },
        chatHosts: [{ kind: 'self' }, { kind: 'environment', environmentId: 'vm-env-1' }]
      }
    )

    const outcome = await sleepWorkspace(deps, target, true, batchGate(), () => false)

    expect(outcome.failureCode).toBe('sleepActiveChat')
    expect(events).toEqual(['env:session.tabs.list'])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })

  it('rechecks local unsaved edits after remote probes settle so edits made during the remote wait block sleep', async () => {
    let unsaved = false
    const { events, target, deps } = createHarness(
      {
        hasUnsavedEdits: () => unsaved,
        hasActiveLocalChat: async () => false,
        callEnvironment: () => async (method) => {
          events.push(`env:${method}`)
          if (method === 'session.tabs.list') {
            unsaved = true
            return { tabs: [] }
          }
          return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
        }
      },
      {
        terminalHost: { kind: 'environment', environmentId: 'vm-env-1' },
        chatHosts: [{ kind: 'self' }, { kind: 'environment', environmentId: 'vm-env-1' }]
      }
    )

    const outcome = await sleepWorkspace(deps, target, true, batchGate(), () => false)

    expect(outcome.failureCode).toBe('sleepUnsavedEdits')
    expect(events).toEqual(['env:session.tabs.list'])
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })
})

describe('beforeSuspendEphemeralVmWorkspace runtime integration and trust boundaries', () => {
  function createRepoStore(repoPath: string, trustedRepoWide: boolean): Store {
    return new Store({
      serializedState: JSON.stringify({
        repos: [
          {
            id: 'repo-1',
            path: repoPath,
            displayName: 'Potato Repo',
            badgeColor: '#000000',
            addedAt: 1
          }
        ],
        ui: trustedRepoWide ? { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } : {}
      })
    })
  }

  it('runs a snapshotted beforeSuspend script and keeps the VM runtime status running on refusal', async () => {
    const userDataPath = makeTempDir('orca-vm-preflight-ud-')
    const repoPath = makeTempDir('orca-vm-preflight-repo-')
    const scriptPath = join(repoPath, 'check.mjs')
    writeFileSync(scriptPath, 'console.error("Foreground server listening"); process.exit(1)\n')
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`

    upsertEphemeralVmRuntime(userDataPath, {
      id: 'vm-run-1',
      recipeId: 'potato',
      repoId: 'repo-1',
      repoPath,
      workspaceId: WS,
      recipe: {
        id: 'potato',
        name: 'Good Potato',
        create: './create.sh',
        beforeSuspend: command,
        suspend: './suspend.sh',
        resume: './resume.sh'
      },
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1,
      recipeResult: {
        schemaVersion: 1,
        connection: {
          type: 'ssh',
          projectRoot: '/workspace',
          target: { label: 'Potato', host: 'potato.local', port: 22, username: 'dev' }
        }
      }
    })

    const result = await beforeSuspendEphemeralVmWorkspace(
      createRepoStore(repoPath, false),
      userDataPath,
      WS
    )

    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused',
      error: 'Before-suspend check refused sleep: Foreground server listening'
    })
    expect(listEphemeralVmRuntimes(userDataPath)[0]?.status).toBe('running')
  })

  it('does not execute an unapproved beforeSuspend added later to orca.yaml, but runs it once repo trust is approved', async () => {
    const userDataPath = makeTempDir('orca-vm-trust-ud-')
    const repoPath = makeTempDir('orca-vm-trust-repo-')
    const scriptPath = join(repoPath, 'check.mjs')
    writeFileSync(scriptPath, 'console.error("Refused by repo hook"); process.exit(1)\n')
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`
    writeFileSync(
      join(repoPath, 'orca.yaml'),
      [
        'environmentRecipes:',
        '  - id: potato',
        '    name: Good Potato',
        '    create: ./create.sh',
        `    beforeSuspend: ${JSON.stringify(command)}`,
        '    suspend: ./suspend.sh',
        '    resume: ./resume.sh'
      ].join('\n')
    )

    upsertEphemeralVmRuntime(userDataPath, {
      id: 'vm-trust-1',
      recipeId: 'potato',
      repoId: 'repo-1',
      repoPath,
      workspaceId: WS,
      recipe: {
        id: 'potato',
        name: 'Good Potato',
        create: './create.sh',
        suspend: './suspend.sh',
        resume: './resume.sh'
      },
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1,
      recipeResult: {
        schemaVersion: 1,
        connection: {
          type: 'ssh',
          projectRoot: '/workspace',
          target: { label: 'Potato', host: 'potato.local', port: 22, username: 'dev' }
        }
      }
    })

    const untrusted = await beforeSuspendEphemeralVmWorkspace(
      createRepoStore(repoPath, false),
      userDataPath,
      WS
    )
    expect(untrusted).toEqual({ ok: true, skipped: true })

    const trusted = await beforeSuspendEphemeralVmWorkspace(
      createRepoStore(repoPath, true),
      userDataPath,
      WS
    )
    expect(trusted).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused',
      error: 'Before-suspend check refused sleep: Refused by repo hook'
    })
  })

  it('strips unapproved beforeSuspend for legacy runtimes without a recipe snapshot, and allows it once approved', async () => {
    const repoPath = makeTempDir('orca-vm-legacy-trust-')
    writeFileSync(
      join(repoPath, 'orca.yaml'),
      [
        'environmentRecipes:',
        '  - id: potato',
        '    name: Good Potato',
        '    create: ./create.sh',
        '    beforeSuspend: ./before-suspend.sh',
        '    suspend: ./suspend.sh',
        '    resume: ./resume.sh'
      ].join('\n')
    )
    const legacyRuntime: EphemeralVmRuntimeRecord = {
      id: 'vm-legacy-1',
      recipeId: 'potato',
      repoId: 'repo-1',
      repoPath,
      workspaceId: WS,
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1
    }

    const untrustedContext = await resolveRuntimeRecipeContextAsync(
      createRepoStore(repoPath, false),
      legacyRuntime
    )
    expect(untrustedContext.recipe.beforeSuspend).toBeUndefined()
    expect(untrustedContext.recipe.suspend).toBe('./suspend.sh')

    const trustedContext = await resolveRuntimeRecipeContextAsync(
      createRepoStore(repoPath, true),
      legacyRuntime
    )
    expect(trustedContext.recipe.beforeSuspend).toBe('./before-suspend.sh')
  })

  it('skips beforeSuspend when the VM host has already lost contact', async () => {
    const userDataPath = makeTempDir('orca-vm-lost-ud-')
    const repoPath = makeTempDir('orca-vm-lost-repo-')
    const envId = 'env-lost-contact-test'
    const scriptPath = join(repoPath, 'should-not-run.mjs')
    writeFileSync(scriptPath, 'console.error("should not run"); process.exit(1)\n')
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`

    upsertEphemeralVmRuntime(userDataPath, {
      id: 'vm-lost-1',
      recipeId: 'potato',
      repoId: 'repo-1',
      repoPath,
      workspaceId: WS,
      connectionMode: 'orca-server',
      runtimeEnvironmentId: envId,
      recipe: {
        id: 'potato',
        name: 'Good Potato',
        create: './create.sh',
        beforeSuspend: command,
        suspend: './suspend.sh',
        resume: './resume.sh'
      },
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1,
      recipeResult: {
        schemaVersion: 1,
        pairingCode: 'test-code',
        projectRoot: '/workspace'
      }
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const now = 1_000_000
    vi.setSystemTime(now)
    noteRuntimeEnvironmentSharedControlContact(
      envId,
      { state: 'reconnecting', reconnectAttempt: 1 },
      now - RUNTIME_CONTACT_LOST_AFTER_MS - 10_000
    )
    noteRuntimeEnvironmentSharedControlContact(
      envId,
      { state: 'reconnecting', reconnectAttempt: 2 },
      now - 5_000
    )
    noteRuntimeEnvironmentSharedControlContact(
      envId,
      { state: 'reconnecting', reconnectAttempt: 3 },
      now - 1_000
    )
    try {
      const result = await beforeSuspendEphemeralVmWorkspace(
        createRepoStore(repoPath, true),
        userDataPath,
        WS
      )
      expect(result).toEqual({ ok: true, skipped: true })
    } finally {
      clearRuntimeEnvironmentContactLoss(envId)
    }
  })

  it('detects persisted unsaved drafts without needing an attached renderer window', () => {
    const store = new Store({
      serializedState: JSON.stringify({
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          openFilesByWorktree: {
            [WS]: [
              {
                id: 'file-1',
                filePath: '/work/a.ts',
                relativePath: 'a.ts',
                worktreeId: WS,
                language: 'typescript',
                dirtyDraftContent: 'const x = 1\n'
              }
            ]
          }
        }
      })
    })
    expect(
      hasHostWorkspaceUnsavedEdits(
        { store },
        {
          worktreeId: WS,
          terminalHost: { kind: 'self' },
          chatHosts: [{ kind: 'self' }]
        }
      )
    ).toBe(true)
    expect(
      hasHostWorkspaceUnsavedEdits(
        { store },
        {
          worktreeId: 'repo-1::/other',
          terminalHost: { kind: 'self' },
          chatHosts: [{ kind: 'self' }]
        }
      )
    ).toBe(false)
  })

  it('refuses phone/CLI-initiated sleep when a desktop client reported unsaved combined-diff edits and allows sleep once cleared', async () => {
    const cleanups: (() => void)[] = []
    const service: ClientUnsavedEditorsRuntime = {
      parts: {
        events: {
          subscriptions: {
            register: (_key: string, cleanup: () => void) => {
              cleanups.push(cleanup)
            }
          }
        }
      }
    }

    try {
      reportClientUnsavedEditors(service, 'conn-desktop', 'win-1', [WS])

      const blocked = createHarness({
        hasUnsavedEdits: (target) => hasHostWorkspaceUnsavedEdits({ service }, target)
      })
      const blockedOutcome = await sleepWorkspace(
        blocked.deps,
        blocked.target,
        true,
        batchGate(),
        () => false
      )
      expect(blockedOutcome.failureCode).toBe('sleepUnsavedEdits')
      expect(blocked.events).toEqual([])
      expect(blocked.deps.sleepOwnTerminals).not.toHaveBeenCalled()
      expect(blocked.deps.stopOwnChats).not.toHaveBeenCalled()
      expect(blocked.deps.suspendVm).not.toHaveBeenCalled()

      reportClientUnsavedEditors(service, 'conn-desktop', 'win-1', [])

      const allowed = createHarness({
        hasUnsavedEdits: (target) => hasHostWorkspaceUnsavedEdits({ service }, target)
      })
      const allowedOutcome = await sleepWorkspace(
        allowed.deps,
        allowed.target,
        true,
        batchGate(),
        () => false
      )
      expect(allowedOutcome.failure).toBeUndefined()
      expect(allowed.events).toEqual([
        'notify:started',
        'stop-terminals',
        'stop-chats',
        'suspend-vm',
        'notify:ended'
      ])
    } finally {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  })

  it('refuses environment-workspace sleep before phase started when remote session.tabs.list reports hasClientUnsavedEditors on clean combined-diff tabs', async () => {
    const { events, target, deps } = createHarness(
      {
        callEnvironment: () => async (method) => {
          events.push(`env:${method}`)
          if (method === 'session.tabs.list') {
            return {
              worktree: WS,
              tabs: [{ type: 'file', id: 'combined-diff-1', isDirty: false }],
              hasClientUnsavedEditors: true
            }
          }
          return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
        }
      },
      {
        terminalHost: { kind: 'environment', environmentId: 'vm-env-1' },
        chatHosts: [{ kind: 'self' }, { kind: 'environment', environmentId: 'vm-env-1' }]
      }
    )

    const outcome = await sleepWorkspace(deps, target, true, batchGate(), () => false)

    expect(outcome.failureCode).toBe('sleepUnsavedEdits')
    expect(events).toEqual(['env:session.tabs.list'])
    expect(events).not.toContain('notify:started')
    expect(deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(deps.stopOwnChats).not.toHaveBeenCalled()
    expect(deps.suspendVm).not.toHaveBeenCalled()
  })

  it('rechecks unsaved edits after the local Chat probe settles in both direct and post-preflight paths', async () => {
    // Path 1: direct sleep (no beforeSuspendVm) — edit arrives while hasActiveLocalChat awaits.
    let directUnsaved = false
    const direct = createHarness({
      hasUnsavedEdits: () => directUnsaved,
      hasActiveLocalChat: async () => {
        directUnsaved = true
        return false
      }
    })
    const directOutcome = await sleepWorkspace(
      direct.deps,
      direct.target,
      true,
      batchGate(),
      () => false
    )
    expect(directOutcome.failureCode).toBe('sleepUnsavedEdits')
    expect(direct.events).toEqual([])
    expect(direct.deps.sleepOwnTerminals).not.toHaveBeenCalled()
    expect(direct.deps.stopOwnChats).not.toHaveBeenCalled()
    expect(direct.deps.suspendVm).not.toHaveBeenCalled()

    // Path 2: post-preflight final check (both ran and skipped beforeSuspendVm).
    for (const skipped of [false, true]) {
      let postUnsaved = false
      let chatCalls = 0
      const post = createHarness({
        hasUnsavedEdits: () => postUnsaved,
        hasActiveLocalChat: async () => {
          chatCalls += 1
          if (chatCalls === 2) {
            postUnsaved = true
          }
          return false
        },
        beforeSuspendVm: async () => {
          post.events.push('before-suspend')
          return { ok: true, skipped }
        }
      })
      const postOutcome = await sleepWorkspace(
        post.deps,
        post.target,
        true,
        batchGate(),
        () => false
      )
      expect(postOutcome.failureCode).toBe('sleepUnsavedEdits')
      expect(post.events).toEqual(['before-suspend'])
      expect(post.events).not.toContain('notify:started')
      expect(post.deps.sleepOwnTerminals).not.toHaveBeenCalled()
      expect(post.deps.stopOwnChats).not.toHaveBeenCalled()
      expect(post.deps.suspendVm).not.toHaveBeenCalled()
    }
  })
})
