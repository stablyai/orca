import { describe, expect, it, vi } from 'vitest'
import { TerminalCreation } from './terminal-creation'
import { dispatchPtySpawn } from '../../../ipc/pty/spawn/spawn-dispatch'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { ProjectTerminalSpawnAdmission } from '../stop/project-terminal-spawn-admission'
import { WorktreeTerminalLeases } from '../stop/worktree-terminal-leases'
import { resolveSshWorktreeIdFallback } from '../../workspaces/catalog/resolved-worktree-row'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TerminalCreationHost, TerminalCreationStarts } from './terminal-creation-contract'

function makeSyntheticHarness(args: {
  initialInstanceId: string | undefined
  swapDuringResolveCreateOptions?: () => string | undefined
  swapDuringCheckFreshStart?: () => string | undefined
  swapDuringLeaseAcquire?: () => string | undefined
  swapBeforeProviderSpawn?: () => string | undefined
}) {
  let instanceId = args.initialInstanceId
  const createdAt = Date.parse('2026-12-28T12:00:00.250Z')
  const worktreeId = 'repo-1::/synthetic/wt-swap'
  const panePublications: unknown[] = []
  const providerSpawns: unknown[] = []
  const lease = new ProjectTerminalSpawnAdmission(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store exposes only repo listing and read-only worktree metadata.
      ({
        getRepos: () => [{ id: 'repo-1', connectionId: null }],
        peekWorktreeMetaForHost: (id: string, hostId: string) =>
          id === worktreeId && hostId === 'local'
            ? instanceId !== undefined
              ? { instanceId }
              : {}
            : undefined
      }) as never,
    new WorktreeTerminalLeases(() => {})
  )

  const store = {
    getSettings: () => ({}),
    getRepos: () => [{ id: 'repo-1', connectionId: null }],
    peekWorktreeMetaForHost: (id: string, hostId: string) =>
      id === worktreeId && hostId === 'local'
        ? instanceId !== undefined
          ? { instanceId }
          : {}
        : undefined,
    getWorkspaceSession: () => ({}),
    parts: {
      ptyBindings: {
        admitTerminalPane: async (admission: unknown) => {
          panePublications.push(admission)
          return 'admitted' as const
        },
        withdrawTerminalPane: async () => null
      }
    }
  }

  const ptyController = {
    spawn: vi.fn(async (spawnOpts: Record<string, unknown>) => {
      const release = await lease.acquire(spawnWorktreeTarget(worktreeId, null), {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards synthetic expectedCheckout option into lease.acquire.
        expectedCheckout: spawnOpts.expectedCheckout as never
      })
      try {
        if (args.swapBeforeProviderSpawn) {
          instanceId = args.swapBeforeProviderSpawn()
        }
        providerSpawns.push(spawnOpts)
        return {
          id: 'pty-synthetic-1',
          incarnationId: 'inc-synthetic-1',
          title: 'Synthetic'
        }
      } finally {
        release()
      }
    })
  }

  const host: TerminalCreationHost = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal controller exposes spawn only.
    getPtyController: () => ptyController as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers admission and read-only metadata lookup.
    getStore: () => store as never,
    resolveLaunchScope: async () => ({
      id: worktreeId,
      path: '/synthetic/wt-swap',
      connectionId: null,
      repo: null,
      folderWorkspace: null,
      ...(instanceId !== undefined ? { instanceId } : {}),
      createdAt
    }),
    getWorkspaceSession: () => null,
    getShownGroupId: () => undefined,
    handleForPaneSpawn: (paneKey) => `term_${paneKey}`,
    getWindowNotifier: () => null,
    createInWindow: async () => {
      throw new Error('unexpected createInWindow')
    }
  }

  const starts = {
    launches: {
      resolveCreateOptions: async (_ws: unknown, opts: Record<string, unknown>) => {
        if (args.swapDuringResolveCreateOptions) {
          instanceId = args.swapDuringResolveCreateOptions()
        }
        return opts
      },
      checkFreshStart: async () => {
        if (args.swapDuringCheckFreshStart) {
          instanceId = args.swapDuringCheckFreshStart()
        }
      }
    },
    launchRecords: {
      startNow: () => 0,
      savedResultOf: () => ({}),
      record: () => {}
    },
    inputs: {
      firstPaneSize: () => ({ cols: 80, rows: 24 }),
      workspaceEnv: (_ws: unknown, env: Record<string, string>) => env
    },
    agentTeams: {
      prepare: async () => ({
        plan: null,
        sequencedStartupCommand: undefined,
        effectiveLaunchConfig: undefined
      }),
      acceptOutcome: () => {},
      acceptFresh: () => {},
      release: () => {}
    },
    paneStarts: {
      spawnArgs: () => ({})
    },
    spawned: {
      assertRegistrationAllowed: () => {},
      bind: () => {},
      record: () => null,
      issueHandle: () => 'term-synthetic-1',
      executionHostMetadata: () => ({})
    },
    sessionTabs: {
      publish: () => {}
    },
    agentLaunches: {
      deliverFollowup: async (terminal: unknown) => terminal
    },
    workspacesAwaitingAgentTab: new Set<string>()
  }

  return {
    creation: new TerminalCreation(
      host,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal starts covers TerminalCreation.create path.
      starts as unknown as TerminalCreationStarts
    ),
    worktreeId,
    lease,
    panePublications,
    providerSpawns,
    setInstanceId: (next: string | undefined) => {
      instanceId = next
    }
  }
}

describe('TerminalCreation late checkout identity enforcement (#89648)', () => {
  it('refuses publish and PTY spawn when checkout swaps during resolveCreateOptions', async () => {
    const h = makeSyntheticHarness({
      initialInstanceId: 'inst-original',
      swapDuringResolveCreateOptions: () => 'inst-replacement'
    })

    await expect(
      h.creation.create(`id:${h.worktreeId}`, {
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    ).rejects.toThrow('checkout_identity_changed')

    expect(h.panePublications).toHaveLength(0)
    expect(h.providerSpawns).toHaveLength(0)
  })

  it('refuses publish and PTY spawn when checkout swaps during checkFreshStart', async () => {
    const h = makeSyntheticHarness({
      initialInstanceId: 'inst-original',
      swapDuringCheckFreshStart: () => 'inst-replacement'
    })

    await expect(
      h.creation.create(`id:${h.worktreeId}`, {
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    ).rejects.toThrow('checkout_identity_changed')

    expect(h.panePublications).toHaveLength(0)
    expect(h.providerSpawns).toHaveLength(0)
  })

  it('refuses uncertain checkout identity (missing instanceId) before publish and spawn', async () => {
    const h = makeSyntheticHarness({
      initialInstanceId: 'inst-original',
      swapDuringResolveCreateOptions: () => undefined
    })

    await expect(
      h.creation.create(`id:${h.worktreeId}`, {
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    ).rejects.toThrow('checkout_identity_changed')

    expect(h.panePublications).toHaveLength(0)
    expect(h.providerSpawns).toHaveLength(0)
  })

  it('publishes once and spawns once for the matching original instance', async () => {
    const h = makeSyntheticHarness({
      initialInstanceId: 'inst-original'
    })

    const created = await h.creation.create(`id:${h.worktreeId}`, {
      expectedCheckout: {
        recordedInstanceId: 'inst-original',
        recordedCreatedAt: '2026-12-28 12:00:00'
      }
    })

    expect(created.ptyId).toBe('pty-synthetic-1')
    expect(h.panePublications).toHaveLength(1)
    expect(h.providerSpawns).toHaveLength(1)
    expect(h.providerSpawns[0]).toMatchObject({
      expectedCheckout: {
        recordedInstanceId: 'inst-original',
        recordedCreatedAt: '2026-12-28 12:00:00'
      }
    })
  })

  it('enforces expectedCheckout through dispatchPtySpawn lease and final validateDispatch before provider.spawn', async () => {
    const worktreeId = 'repo-1::/synthetic/wt-lease'
    const hostId = 'ssh:ssh-synthetic-conn'
    let instanceId: string | undefined = 'inst-original'
    let releaseBeforeSwap: (() => void) | null = null
    const leases = new WorktreeTerminalLeases(() => {})
    const admission = new ProjectTerminalSpawnAdmission(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store exposes repo ownership and read-only metadata lookup.
        ({
          getRepos: () => [{ id: 'repo-1', connectionId: 'ssh-synthetic-conn' }],
          peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
            id === worktreeId && targetHostId === hostId
              ? instanceId !== undefined
                ? { instanceId }
                : {}
              : undefined
        }) as never,
      leases
    )
    const providerSpawn = vi.fn(async () => ({ id: 'pty-leased-1', incarnationId: 'inc-leased-1' }))
    const makeAdapter = (opts: {
      swapBeforeProviderSpawn?: () => string | undefined
      expectedCheckout: { recordedInstanceId?: string | null; recordedCreatedAt?: string | null }
    }) => {
      const store = {
        getRepos: () => [{ id: 'repo-1', connectionId: 'ssh-synthetic-conn' }],
        peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
          id === worktreeId && targetHostId === hostId
            ? instanceId !== undefined
              ? { instanceId }
              : {}
            : undefined
      }
      const state = {
        spawnOptions: { cwd: '/synthetic/wt-lease' },
        cwd: '/synthetic/wt-lease',
        provider: {
          spawn: vi.fn(async () => {
            if (opts.swapBeforeProviderSpawn) {
              instanceId = opts.swapBeforeProviderSpawn()
            }
            return providerSpawn()
          })
        },
        result: { id: '' },
        releaseWorktreeSpawn: undefined,
        preAdoptedStablePane: null,
        stablePaneOwner: null,
        stablePaneBindingPersisted: false,
        pendingRegistrationPtyId: null,
        pendingRegistrationClaim: undefined,
        rejectedRegistrationCandidate: null,
        provedSnapshotSeq: undefined,
        preparedProvisionalExecutionContext: false,
        paneSpawnReservationKey: null,
        paneSpawnReservation: null,
        finishTerminalInstall: () => {},
        effectiveSessionAppId: undefined,
        isDaemonHostSpawn: false,
        expectedWslDistro: null,
        isClaudeLaunch: false,
        provisionalPtySize: undefined,
        ownsNewIncarnation: false,
        resumeAdmission: null,
        codexHomeLaunchStartedAt: undefined,
        codexHomeLaunchStartedSequence: undefined,
        reattachedCodexHomeRoutes: new Map(),
        deps: {
          store,
          trustedTerminalHandleEnv: new Set<string>(),
          runtime: {
            parts: {
              ptyHost: {
                acquireWorktreeTerminalSpawn: (
                  target: Parameters<ProjectTerminalSpawnAdmission['acquire']>[0],
                  leaseOpts: Parameters<ProjectTerminalSpawnAdmission['acquire']>[1]
                ) => admission.acquire(target, leaseOpts),
                ptyExecutionContexts: { prepare: () => false },
                ptyRegistrationClaims: { narrow: () => true }
              },
              catalog: {
                showManagedTerminalWorkspace: async () => ({
                  id: worktreeId,
                  instanceId,
                  createdAt: Date.parse('2026-12-28T12:00:00.250Z')
                })
              },
              window: { windowOwnership: undefined },
              registry: {
                beginPtyRegistration: () => undefined,
                cancelPendingPtyRegistration: () => {},
                assertPtyRegistrationAllowed: () => {}
              },
              output: { getPtyOutputSequence: () => 0 },
              screens: {
                resolveProviderSnapshotSequence: () => undefined,
                synchronizePtyOutputSequenceFromProvider: () => null
              },
              launches: { getTerminalLaunchResult: () => ({}) },
              resume: { agentSessionResumeClaims: undefined }
            }
          }
        },
        args: {
          worktreeId,
          connectionId: 'ssh-synthetic-conn',
          expectedCheckout: opts.expectedCheckout
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
      return {
        state,
        prepare: async () => {},
        commit: async () => ({ kind: 'fresh' }),
        facts: () => ({
          sessionId: undefined,
          paneKey: null
        })
      } as never
    }

    // 1. Checkout swaps while waiting for the exclusive lease -> refused under lease, zero spawns.
    releaseBeforeSwap = await leases.acquire(worktreeId, 'exclusive')
    const waitPromise = dispatchPtySpawn(
      makeAdapter({
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    )
    instanceId = 'inst-replacement'
    releaseBeforeSwap()
    await expect(waitPromise).rejects.toThrow('checkout_identity_changed')
    expect(providerSpawn).not.toHaveBeenCalled()

    // 2. Ambiguous metadata (missing instanceId) -> refused under lease, zero spawns.
    instanceId = undefined
    await expect(
      dispatchPtySpawn(
        makeAdapter({
          expectedCheckout: {
            recordedInstanceId: 'inst-original',
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        })
      )
    ).rejects.toThrow('checkout_identity_changed')
    expect(providerSpawn).not.toHaveBeenCalled()

    // 3. Checkout swaps after lease acquire, before provider.spawn -> refused by validateDispatch, zero spawns.
    instanceId = 'inst-original'
    const lateSwapAdapter: {
      state: {
        deps: {
          runtime: {
            parts: {
              ptyHost: { acquireWorktreeTerminalSpawn: (...args: unknown[]) => Promise<() => void> }
            }
          }
        }
      }
    } = makeAdapter({
      expectedCheckout: {
        recordedInstanceId: 'inst-original',
        recordedCreatedAt: '2026-12-28 12:00:00'
      }
    })
    const realAcquire =
      lateSwapAdapter.state.deps.runtime.parts.ptyHost.acquireWorktreeTerminalSpawn
    lateSwapAdapter.state.deps.runtime.parts.ptyHost.acquireWorktreeTerminalSpawn = async (
      ...args: unknown[]
    ) => {
      const release = await realAcquire(...args)
      instanceId = 'inst-swapped-after-lease'
      return release
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards test adapter back into dispatchPtySpawn.
    await expect(dispatchPtySpawn(lateSwapAdapter as never)).rejects.toThrow(
      'checkout_identity_changed'
    )
    expect(providerSpawn).not.toHaveBeenCalled()

    // 4. Matching original instance spawns once.
    instanceId = 'inst-original'
    const facts = await dispatchPtySpawn(
      makeAdapter({
        expectedCheckout: {
          recordedInstanceId: 'inst-original',
          recordedCreatedAt: '2026-12-28 12:00:00'
        }
      })
    )
    expect(facts.sessionId).toBeUndefined()
    expect(providerSpawn).toHaveBeenCalledTimes(1)
  })

  it('refuses legacy createdAt-only swap after lease acquire despite stale resolvedWorkspace snapshot', async () => {
    const worktreeId = 'repo-1::/synthetic/wt-legacy'
    const hostId = 'ssh:ssh-synthetic-conn'
    const origCreatedAt = Date.parse('2026-12-28T11:55:00.000Z')
    const replacedCreatedAt = Date.parse('2026-12-28T12:00:03.000Z')
    let instanceId: string | undefined = 'inst-legacy-orig'
    let createdAt = origCreatedAt
    const leases = new WorktreeTerminalLeases(() => {})
    const admission = new ProjectTerminalSpawnAdmission(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store exposes repo ownership and read-only metadata lookup.
        ({
          getRepos: () => [{ id: 'repo-1', connectionId: 'ssh-synthetic-conn' }],
          peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
            id === worktreeId && targetHostId === hostId
              ? instanceId !== undefined
                ? { instanceId }
                : {}
              : undefined
        }) as never,
      leases
    )
    const providerSpawn = vi.fn(async () => ({ id: 'pty-legacy-1', incarnationId: 'inc-legacy-1' }))
    const makeLegacyAdapter = (staleCreatedAt: number) => {
      const store = {
        getRepos: () => [{ id: 'repo-1', connectionId: 'ssh-synthetic-conn' }],
        peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
          id === worktreeId && targetHostId === hostId
            ? instanceId !== undefined
              ? { instanceId }
              : {}
            : undefined
      }
      const state = {
        spawnOptions: { cwd: '/synthetic/wt-legacy' },
        cwd: '/synthetic/wt-legacy',
        provider: { spawn: vi.fn(async () => providerSpawn()) },
        result: { id: '' },
        releaseWorktreeSpawn: undefined,
        preAdoptedStablePane: null,
        stablePaneOwner: null,
        stablePaneBindingPersisted: false,
        pendingRegistrationPtyId: null,
        pendingRegistrationClaim: undefined,
        rejectedRegistrationCandidate: null,
        provedSnapshotSeq: undefined,
        preparedProvisionalExecutionContext: false,
        paneSpawnReservationKey: null,
        paneSpawnReservation: null,
        finishTerminalInstall: () => {},
        effectiveSessionAppId: undefined,
        isDaemonHostSpawn: false,
        expectedWslDistro: null,
        isClaudeLaunch: false,
        provisionalPtySize: undefined,
        ownsNewIncarnation: false,
        resumeAdmission: null,
        codexHomeLaunchStartedAt: undefined,
        codexHomeLaunchStartedSequence: undefined,
        reattachedCodexHomeRoutes: new Map(),
        deps: {
          store,
          trustedTerminalHandleEnv: new Set<string>(),
          runtime: {
            parts: {
              ptyHost: {
                acquireWorktreeTerminalSpawn: (
                  target: Parameters<ProjectTerminalSpawnAdmission['acquire']>[0],
                  leaseOpts: Parameters<ProjectTerminalSpawnAdmission['acquire']>[1]
                ) => admission.acquire(target, leaseOpts),
                ptyExecutionContexts: { prepare: () => false },
                ptyRegistrationClaims: { narrow: () => true }
              },
              catalog: {
                showManagedTerminalWorkspace: async () => ({
                  id: worktreeId,
                  ...(instanceId !== undefined ? { instanceId } : {}),
                  createdAt
                })
              },
              window: { windowOwnership: undefined },
              registry: {
                beginPtyRegistration: () => undefined,
                cancelPendingPtyRegistration: () => {},
                assertPtyRegistrationAllowed: () => {}
              },
              output: { getPtyOutputSequence: () => 0 },
              screens: {
                resolveProviderSnapshotSequence: () => undefined,
                synchronizePtyOutputSequenceFromProvider: () => null
              },
              launches: { getTerminalLaunchResult: () => ({}) },
              resume: { agentSessionResumeClaims: undefined }
            }
          }
        },
        args: {
          worktreeId,
          connectionId: 'ssh-synthetic-conn',
          resolvedWorkspace: {
            id: worktreeId,
            path: '/synthetic/wt-legacy',
            connectionId: 'ssh-synthetic-conn',
            repo: null,
            folderWorkspace: null,
            instanceId: 'inst-legacy-orig',
            createdAt: staleCreatedAt
          },
          expectedCheckout: {
            recordedInstanceId: null,
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        }
      }
      return {
        state,
        prepare: async () => {},
        commit: async () => ({ kind: 'fresh' }),
        facts: () => ({ sessionId: undefined, paneKey: null })
      }
    }

    // 1. Pre-lease swap (11:55 -> 12:00:03) -> refused under lease, zero spawns.
    instanceId = 'inst-legacy-replaced'
    createdAt = replacedCreatedAt
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await expect(dispatchPtySpawn(makeLegacyAdapter(origCreatedAt) as never)).rejects.toThrow(
      'checkout_identity_changed'
    )
    expect(providerSpawn).not.toHaveBeenCalled()

    // 2. Missing instanceId evidence -> fail closed, zero spawns.
    instanceId = undefined
    createdAt = origCreatedAt
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await expect(dispatchPtySpawn(makeLegacyAdapter(origCreatedAt) as never)).rejects.toThrow(
      'checkout_identity_changed'
    )
    expect(providerSpawn).not.toHaveBeenCalled()

    // 3. Post-lease swap (11:55 at lease -> 12:00:03 before validateDispatch, stale resolvedWorkspace keeps 11:55).
    instanceId = 'inst-legacy-orig'
    createdAt = origCreatedAt
    const postLeaseAdapter = makeLegacyAdapter(origCreatedAt)
    const realAcquire =
      postLeaseAdapter.state.deps.runtime.parts.ptyHost.acquireWorktreeTerminalSpawn
    postLeaseAdapter.state.deps.runtime.parts.ptyHost.acquireWorktreeTerminalSpawn = async (
      ...args: Parameters<typeof realAcquire>
    ) => {
      const release = await realAcquire(...args)
      instanceId = 'inst-legacy-replaced'
      createdAt = replacedCreatedAt
      return release
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await expect(dispatchPtySpawn(postLeaseAdapter as never)).rejects.toThrow(
      'checkout_identity_changed'
    )
    expect(providerSpawn).not.toHaveBeenCalled()

    // 4. Original legacy 11:55 instance unchanged through lease and validateDispatch spawns once.
    instanceId = 'inst-legacy-orig'
    createdAt = origCreatedAt
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await dispatchPtySpawn(makeLegacyAdapter(origCreatedAt) as never)
    expect(providerSpawn).toHaveBeenCalledTimes(1)
  })

  it('refuses legacy SSH fallback row lacking instanceId when current host metadata already swapped to a new instance', async () => {
    const worktreeId = 'repo-1::/synthetic/wt-ssh-fallback'
    const hostId = 'ssh:ssh-synthetic-conn'
    const origCreatedAt = Date.parse('2026-12-28T11:55:00.000Z')
    let currentMetaInstanceId: string | undefined = 'inst-ssh-orig'
    const leases = new WorktreeTerminalLeases(() => {})
    const store = {
      getRepos: () => [
        { id: 'repo-1', path: '/synthetic/repo', connectionId: 'ssh-synthetic-conn' }
      ],
      getWorktreeMeta: () => ({
        displayName: 'wt',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        sortOrder: 0,
        lastActivityAt: origCreatedAt,
        createdAt: origCreatedAt
      }),
      peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
        id === worktreeId && targetHostId === hostId
          ? currentMetaInstanceId !== undefined
            ? { instanceId: currentMetaInstanceId }
            : {}
          : undefined
    }
    const admission = new ProjectTerminalSpawnAdmission(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store covers repo ownership and read-only metadata lookup.
      () => store as never,
      leases
    )
    const providerSpawn = vi.fn(async () => ({ id: 'pty-ssh-1', incarnationId: 'inc-ssh-1' }))
    const adapter = {
      state: {
        spawnOptions: { cwd: '/synthetic/wt-ssh-fallback' },
        cwd: '/synthetic/wt-ssh-fallback',
        provider: { spawn: vi.fn(async () => providerSpawn()) },
        result: { id: '' },
        releaseWorktreeSpawn: undefined,
        preAdoptedStablePane: null,
        stablePaneOwner: null,
        stablePaneBindingPersisted: false,
        pendingRegistrationPtyId: null,
        pendingRegistrationClaim: undefined,
        rejectedRegistrationCandidate: null,
        provedSnapshotSeq: undefined,
        preparedProvisionalExecutionContext: false,
        paneSpawnReservationKey: null,
        paneSpawnReservation: null,
        finishTerminalInstall: () => {},
        effectiveSessionAppId: undefined,
        isDaemonHostSpawn: false,
        expectedWslDistro: null,
        isClaudeLaunch: false,
        provisionalPtySize: undefined,
        ownsNewIncarnation: false,
        resumeAdmission: null,
        codexHomeLaunchStartedAt: undefined,
        codexHomeLaunchStartedSequence: undefined,
        reattachedCodexHomeRoutes: new Map(),
        deps: {
          store,
          trustedTerminalHandleEnv: new Set<string>(),
          runtime: {
            parts: {
              ptyHost: {
                acquireWorktreeTerminalSpawn: (
                  target: Parameters<ProjectTerminalSpawnAdmission['acquire']>[0],
                  leaseOpts: Parameters<ProjectTerminalSpawnAdmission['acquire']>[1]
                ) => admission.acquire(target, leaseOpts),
                ptyExecutionContexts: { prepare: () => false },
                ptyRegistrationClaims: { narrow: () => true }
              },
              catalog: {
                showManagedTerminalWorkspace: async (
                  _selector: string,
                  requiredHostId?: ExecutionHostId
                ) => {
                  // Simulate SSH listing empty: without requiredHostId, resolveSshWorktreeIdFallback returns a stale row without instanceId.
                  const [fallback] = resolveSshWorktreeIdFallback(
                    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store satisfies resolveSshWorktreeIdFallback.
                    store as never,
                    worktreeId,
                    requiredHostId
                  )
                  // Before await resolves, current execution-host metadata swaps to a replacement instance (12:00:03).
                  currentMetaInstanceId = 'inst-ssh-new-120003'
                  return fallback ?? null
                }
              },
              window: { windowOwnership: undefined },
              registry: {
                beginPtyRegistration: () => undefined,
                cancelPendingPtyRegistration: () => {},
                assertPtyRegistrationAllowed: () => {}
              },
              output: { getPtyOutputSequence: () => 0 },
              screens: {
                resolveProviderSnapshotSequence: () => undefined,
                synchronizePtyOutputSequenceFromProvider: () => null
              },
              launches: { getTerminalLaunchResult: () => ({}) },
              resume: { agentSessionResumeClaims: undefined }
            }
          }
        },
        args: {
          worktreeId,
          connectionId: 'ssh-synthetic-conn',
          expectedCheckout: {
            recordedInstanceId: null,
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        }
      },
      prepare: async () => {},
      commit: async () => ({ kind: 'fresh' }),
      facts: () => ({ sessionId: undefined, paneKey: null })
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await expect(dispatchPtySpawn(adapter as never)).rejects.toThrow('checkout_identity_changed')
    expect(providerSpawn).not.toHaveBeenCalled()

    // Even if a caller directly returns a fallback row lacking instanceId (ignoring requiredHostId), admission must refuse.
    adapter.state.deps.runtime.parts.catalog.showManagedTerminalWorkspace = async () => {
      const [fallback] = resolveSshWorktreeIdFallback(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store satisfies resolveSshWorktreeIdFallback.
        store as never,
        worktreeId,
        undefined
      )
      currentMetaInstanceId = 'inst-ssh-new-120003'
      return fallback ?? null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn and executePtySpawn.
    await expect(dispatchPtySpawn(adapter as never)).rejects.toThrow('checkout_identity_changed')
    expect(providerSpawn).not.toHaveBeenCalled()

    // Ordinary open without expectedCheckout still spawns once.
    const ordinary = makeSyntheticHarness({ initialInstanceId: 'inst-original' })
    const ordinaryCreated = await ordinary.creation.create(`id:${ordinary.worktreeId}`)
    expect(ordinaryCreated.ptyId).toBe('pty-synthetic-1')
    expect(ordinary.panePublications).toHaveLength(1)
    expect(ordinary.providerSpawns).toHaveLength(1)
  })
})
