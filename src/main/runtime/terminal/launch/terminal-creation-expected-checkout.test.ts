import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalCreation } from './terminal-creation'
import { OwnedMobileTerminals } from './owned-mobile-terminals'
import { TerminalWorkspaceTargets } from './terminal-workspace-targets'
import { WorkspaceAgentSessionResume } from '../../session-lifecycle/projection/resume-agent-session-in-workspace'
import { dispatchPtySpawn } from '../../../ipc/pty/spawn/spawn-dispatch'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { ProjectTerminalSpawnAdmission } from '../stop/project-terminal-spawn-admission'
import { WorktreeTerminalLeases } from '../stop/worktree-terminal-leases'
import { hostSleepKey } from '../stop/worktree-terminal-sleep-key'
import type { TerminalCreationHost, TerminalCreationStarts } from './terminal-creation-contract'

const materializeWorktreePushTargetRemote = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('../../../git/remotes/worktree-push-target-materialization', () => ({
  materializeWorktreePushTargetRemote
}))

function makeCreationHarness(args: {
  initialInstanceId: string | undefined
  swapDuringResolve?: () => string | undefined
  swapDuringCheck?: () => string | undefined
}) {
  let instanceId = args.initialInstanceId
  const createdAt = Date.parse('2026-12-28T12:00:00.250Z')
  const worktreeId = 'repo-1::/synthetic/wt-swap'
  const publications: unknown[] = []
  const spawns: unknown[] = []
  const lease = new ProjectTerminalSpawnAdmission(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store exposes repo listing and metadata peek.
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
          publications.push(admission)
          return 'admitted' as const
        },
        withdrawTerminalPane: async () => null
      }
    }
  }
  const ptyController = {
    spawn: vi.fn(async (spawnOpts: Record<string, unknown>) => {
      const release = await lease.acquire(spawnWorktreeTarget(worktreeId, null), {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards expectedCheckout option.
        expectedCheckout: spawnOpts.expectedCheckout as never
      })
      try {
        spawns.push(spawnOpts)
        return { id: 'pty-synthetic-1', incarnationId: 'inc-synthetic-1', title: 'Synthetic' }
      } finally {
        release()
      }
    })
  }
  const host: TerminalCreationHost = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal controller covers spawn.
    getPtyController: () => ptyController as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers admission and metadata peek.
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
        if (args.swapDuringResolve) {
          instanceId = args.swapDuringResolve()
        }
        return opts
      },
      checkFreshStart: async () => {
        if (args.swapDuringCheck) {
          instanceId = args.swapDuringCheck()
        }
      }
    },
    launchRecords: { startNow: () => 0, savedResultOf: () => ({}), record: () => {} },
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
    paneStarts: { spawnArgs: () => ({}) },
    spawned: {
      assertRegistrationAllowed: () => {},
      bind: () => {},
      record: () => null,
      issueHandle: () => 'term-synthetic-1',
      executionHostMetadata: () => ({})
    },
    sessionTabs: { publish: () => {} },
    agentLaunches: { deliverFollowup: async (terminal: unknown) => terminal },
    workspacesAwaitingAgentTab: new Set<string>()
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal starts covers TerminalCreation.create.
    creation: new TerminalCreation(host, starts as unknown as TerminalCreationStarts),
    worktreeId,
    publications,
    spawns
  }
}

function makeDispatchHarness(opts: {
  worktreeId: string
  hostId: string
  connectionId: string | null
  initialInstanceId: string | undefined
  createdAtMs: number
  onEvent?: (event: unknown) => void
}) {
  let instanceId = opts.initialInstanceId
  const leases = new WorktreeTerminalLeases((event) => opts.onEvent?.(event))
  const admission = new ProjectTerminalSpawnAdmission(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers repo ownership and metadata peek.
      ({
        getRepos: () => [{ id: 'repo-1', connectionId: opts.connectionId }],
        peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
          id === opts.worktreeId && targetHostId === opts.hostId
            ? instanceId !== undefined
              ? { instanceId }
              : {}
            : undefined
      }) as never,
    leases
  )
  const providerSpawn = vi.fn(async () => ({ id: 'pty-leased-1', incarnationId: 'inc-leased-1' }))
  const makeAdapter = (cfg: {
    swapBeforeProviderSpawn?: () => string | undefined
    expectedCheckout: { recordedInstanceId?: string | null; recordedCreatedAt?: string | null }
  }) => {
    const state = {
      spawnOptions: { cwd: '/synthetic/wt-lease' },
      cwd: '/synthetic/wt-lease',
      provider: {
        spawn: vi.fn(async () => {
          if (cfg.swapBeforeProviderSpawn) {
            instanceId = cfg.swapBeforeProviderSpawn()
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
        store: {
          getRepos: () => [{ id: 'repo-1', connectionId: opts.connectionId }],
          peekWorktreeMetaForHost: (id: string, targetHostId: string) =>
            id === opts.worktreeId && targetHostId === opts.hostId
              ? instanceId !== undefined
                ? { instanceId }
                : {}
              : undefined
        },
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
                id: opts.worktreeId,
                instanceId,
                createdAt: opts.createdAtMs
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
        worktreeId: opts.worktreeId,
        connectionId: opts.connectionId,
        expectedCheckout: cfg.expectedCheckout
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal adapter covers dispatchPtySpawn.
    return {
      state,
      prepare: async () => {},
      commit: async () => ({ kind: 'fresh' }),
      facts: () => ({ sessionId: undefined, paneKey: null })
    } as never
  }
  return {
    leases,
    admission,
    providerSpawn,
    makeAdapter,
    setInstanceId: (next: string | undefined) => {
      instanceId = next
    }
  }
}

describe('expected checkout enforcement (#89648)', () => {
  it('refuses publish and spawn on swap or missing instanceId, and succeeds for matching instance', async () => {
    for (const cfg of [
      { initialInstanceId: 'inst-original', swapDuringResolve: () => 'inst-replaced' },
      { initialInstanceId: 'inst-original', swapDuringCheck: () => 'inst-replaced' },
      { initialInstanceId: undefined }
    ]) {
      const h = makeCreationHarness(cfg)
      await expect(
        h.creation.create(h.worktreeId, {
          expectedCheckout: {
            recordedInstanceId: 'inst-original',
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        })
      ).rejects.toThrow('checkout_identity_changed')
      expect(h.publications).toHaveLength(0)
      expect(h.spawns).toHaveLength(0)
    }

    const ok = makeCreationHarness({ initialInstanceId: 'inst-original' })
    await ok.creation.create(ok.worktreeId, {
      expectedCheckout: {
        recordedInstanceId: 'inst-original',
        recordedCreatedAt: '2026-12-28 12:00:00'
      }
    })
    expect(ok.publications).toHaveLength(1)
    expect(ok.spawns).toHaveLength(1)
  })

  it('refuses queued swap under lease and keeps sleeping workspace asleep on mismatch', async () => {
    const events: unknown[] = []
    const worktreeId = 'repo-1::/synthetic/wt-lease'
    const h = makeDispatchHarness({
      worktreeId,
      hostId: 'ssh:ssh-synthetic-conn',
      connectionId: 'ssh-synthetic-conn',
      initialInstanceId: 'inst-original',
      createdAtMs: Date.parse('2026-12-28T12:00:00.250Z'),
      onEvent: (event) => events.push(event)
    })
    h.leases.sleepStates.set(hostSleepKey('ssh:ssh-synthetic-conn', worktreeId), {
      worktreeId,
      generation: 1,
      phase: 'sleeping',
      ptyIds: [],
      terminalHandles: [],
      terminalHandlesByPtyId: {}
    })
    h.setInstanceId('inst-replaced')
    await expect(
      dispatchPtySpawn(
        h.makeAdapter({
          expectedCheckout: {
            recordedInstanceId: 'inst-original',
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        })
      )
    ).rejects.toThrow('checkout_identity_changed')
    expect(h.providerSpawn).not.toHaveBeenCalled()
    expect(h.leases.isSleepHeld(worktreeId, 'ssh:ssh-synthetic-conn')).toBe(true)
    expect(events).toEqual([])
  })

  it('refuses spawn at the final guard before provider.spawn when checkout swaps after lease acquisition', async () => {
    const worktreeId = 'repo-1::/synthetic/wt-final-guard'
    const h = makeDispatchHarness({
      worktreeId,
      hostId: 'ssh:ssh-synthetic-conn',
      connectionId: 'ssh-synthetic-conn',
      initialInstanceId: 'inst-original',
      createdAtMs: Date.parse('2026-12-28T12:00:00.250Z')
    })
    const adapter = h.makeAdapter({
      expectedCheckout: {
        recordedInstanceId: 'inst-original',
        recordedCreatedAt: '2026-12-28 12:00:00'
      }
    })
    const origAcquire = h.admission.acquire.bind(h.admission)
    vi.spyOn(h.admission, 'acquire').mockImplementationOnce(async (target, opts) => {
      const release = await origAcquire(target, opts)
      h.setInstanceId('inst-swapped-before-spawn')
      return release
    })
    await expect(dispatchPtySpawn(adapter)).rejects.toThrow('checkout_identity_changed')
    expect(h.providerSpawn).not.toHaveBeenCalled()
  })

  it('emits only one woken event when two concurrent spawns wake the same sleeping workspace', async () => {
    const events: unknown[] = []
    const leases = new WorktreeTerminalLeases((event) => events.push(event))
    const worktreeId = 'repo-1::/synthetic/wt-wake'
    const target = spawnWorktreeTarget(worktreeId, null)!
    leases.sleepStates.set(hostSleepKey('local', worktreeId), {
      worktreeId,
      generation: 1,
      phase: 'sleeping',
      ptyIds: [],
      terminalHandles: [],
      terminalHandlesByPtyId: {}
    })
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const a = leases.acquireSpawn(target, { beforeWake: () => gate })
    const b = leases.acquireSpawn(target, { beforeWake: () => gate })
    await Promise.resolve()
    releaseGate()
    const [releaseA, releaseB] = await Promise.all([a, b])
    releaseA()
    releaseB()
    expect(events).toHaveLength(1)
  })

  it('refuses legacy createdAt-only swap and stale SSH metadata lacking instanceId', async () => {
    const worktreeId = 'repo-1::/synthetic/wt-legacy'
    const h = makeDispatchHarness({
      worktreeId,
      hostId: 'ssh:ssh-synthetic-conn',
      connectionId: 'ssh-synthetic-conn',
      initialInstanceId: undefined,
      createdAtMs: Date.parse('2026-12-28T12:00:05.000Z')
    })
    await expect(
      dispatchPtySpawn(
        h.makeAdapter({
          expectedCheckout: {
            recordedInstanceId: null,
            recordedCreatedAt: '2026-12-28 12:00:00'
          }
        })
      )
    ).rejects.toThrow('checkout_identity_changed')
    expect(h.providerSpawn).not.toHaveBeenCalled()
  })
})

describe('deferred push-target materialization ordering (#89648)', () => {
  const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 25))
  const expectedCheckout = {
    recordedInstanceId: 'inst-original',
    recordedCreatedAt: '2026-12-28 12:00:00'
  }

  function makeTargetBackedHarness(args: {
    initialInstanceId: string
    swapDuringCheck?: () => string
  }) {
    let instanceId = args.initialInstanceId
    const worktreeId = 'repo-1::/synthetic/wt-push-target'
    const publications: unknown[] = []
    const tabPublications: unknown[] = []
    const spawns: unknown[] = []
    const createTerminalCalls: unknown[] = []
    const metaWrites: unknown[] = []
    const repo = { id: 'repo-1', path: '/synthetic/repo', connectionId: null }
    const store = {
      getSettings: () => ({}),
      getRepos: () => [repo],
      getRepo: () => repo,
      peekWorktreeMetaForHost: (id: string, hostId: string) =>
        id === worktreeId && hostId === 'local' ? { instanceId } : undefined,
      setWorktreeMeta: (...metaArgs: unknown[]) => metaWrites.push(metaArgs),
      getWorkspaceSession: () => ({}),
      parts: {
        ptyBindings: {
          admitTerminalPane: async (admission: unknown) => {
            publications.push(admission)
            return 'admitted' as const
          },
          withdrawTerminalPane: async () => null
        }
      }
    }
    const targets = new TerminalWorkspaceTargets({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers launch scope resolution.
      getStore: () => store as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git worktree case skips folder selection.
      selection: { resolveFolder: () => null, folderLaunchScope: async () => null } as never,
      folderToWorktree: () => {
        throw new Error('unexpected folder')
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal git worktree row with deferred push target.
      resolveGitWorktree: async () =>
        ({
          id: worktreeId,
          repoId: 'repo-1',
          path: '/synthetic/wt-push-target',
          instanceId,
          createdAt: Date.parse('2026-12-28T12:00:00.250Z'),
          pushTarget: {
            remoteName: 'fork',
            remoteUrl: 'https://github.com/synthetic-owner/synthetic-fork.git',
            branchName: 'feature-synthetic',
            remoteCreated: false
          }
        }) as never,
      savedLocalWorktree: () => null,
      showWorktree: async () => {
        throw new Error('unexpected showWorktree')
      }
    })
    const resolveLaunchScope: TerminalCreationHost['resolveLaunchScope'] = (...scopeArgs) =>
      targets.scopeOf(...scopeArgs)
    const ptyController = {
      spawn: vi.fn(async (spawnOpts: Record<string, unknown>) => {
        spawns.push(spawnOpts)
        return { id: 'pty-push-1', incarnationId: 'inc-push-1', title: 'Synthetic' }
      })
    }
    const creation = new TerminalCreation(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal controller covers spawn.
        getPtyController: () => ptyController as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store covers admission.
        getStore: () => store as never,
        resolveLaunchScope,
        getWorkspaceSession: () => null,
        getShownGroupId: () => undefined,
        handleForPaneSpawn: (paneKey) => `term_${paneKey}`,
        getWindowNotifier: () => null,
        createInWindow: async () => {
          throw new Error('unexpected createInWindow')
        }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal starts covers TerminalCreation.create.
      {
        launches: {
          resolveCreateOptions: async (_ws: unknown, opts: Record<string, unknown>) => opts,
          checkFreshStart: async () => {
            if (args.swapDuringCheck) {
              instanceId = args.swapDuringCheck()
            }
          }
        },
        launchRecords: { startNow: () => 0, savedResultOf: () => ({}), record: () => {} },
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
        paneStarts: { spawnArgs: () => ({}) },
        spawned: {
          assertRegistrationAllowed: () => {},
          bind: () => {},
          record: () => null,
          issueHandle: () => 'term-push-1',
          executionHostMetadata: () => ({})
        },
        sessionTabs: { publish: () => {} },
        agentLaunches: { deliverFollowup: async (terminal: unknown) => terminal },
        workspacesAwaitingAgentTab: new Set<string>()
      } as unknown as TerminalCreationStarts
    )
    const owned = new OwnedMobileTerminals(
      {
        resolveLaunchScope,
        createTerminal: async (selector, opts) => {
          createTerminalCalls.push({ selector, opts })
          return creation.create(selector, opts)
        },
        dedupeCreate: async (_client, selector, _id, _s, run) => run(selector, 'term-push-1'),
        getLivePty: () =>
          ({
            pty: {
              ptyId: 'pty-push-1',
              incarnationId: 'inc-push-1',
              title: 'Synthetic',
              launchAgent: null
            }
          }) as never,
        registerPty: () => {},
        paneOfPty: () => ({ tabId: 'tab-1', leafId: 'leaf-1' }) as never,
        getManualTitle: () => null,
        getOrphanStopHost: () => ({}) as never
      },
      {
        mainStoresLayout: () => false,
        getSnapshot: () => undefined,
        storeSnapshot: (_id, snapshot) => snapshot,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test snapshot only contains terminal tabs.
        publish: (snapshot) => {
          tabPublications.push(snapshot)
          return {
            ...snapshot,
            tabs: snapshot.tabs.map((tab) => ({
              ...tab,
              status: 'ready' as const,
              terminal: 'term-push-1'
            }))
          } as never
        },
        getWorkspaceSession: () => null
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activate=false never invokes activation.
      { appliesTo: () => false } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activate=false never writes saved active tab.
      { setActiveTerminal: () => {} } as never
    )
    return {
      worktreeId,
      resolveLaunchScope,
      creation,
      owned,
      publications,
      tabPublications,
      spawns,
      createTerminalCalls,
      metaWrites
    }
  }

  beforeEach(() => {
    materializeWorktreePushTargetRemote.mockClear()
  })

  it('skips push-target materialization on refused desktop and owned-mobile creates', async () => {
    for (const cfg of [
      { initialInstanceId: 'inst-replaced' },
      { initialInstanceId: 'inst-original', swapDuringCheck: () => 'inst-replaced' }
    ]) {
      const desktop = makeTargetBackedHarness(cfg)
      await expect(
        desktop.creation.create(`id:${desktop.worktreeId}`, { expectedCheckout })
      ).rejects.toThrow('checkout_identity_changed')
      await flushMicrotasks()
      expect(materializeWorktreePushTargetRemote).not.toHaveBeenCalled()
      expect(desktop.publications).toHaveLength(0)
      expect(desktop.spawns).toHaveLength(0)
    }

    const mobile = makeTargetBackedHarness({ initialInstanceId: 'inst-replaced' })
    await expect(
      mobile.owned.create(mobile.worktreeId, false, undefined, { expectedCheckout })
    ).rejects.toThrow('checkout_identity_changed')
    await flushMicrotasks()
    expect(materializeWorktreePushTargetRemote).not.toHaveBeenCalled()
    expect(mobile.createTerminalCalls).toHaveLength(0)
    expect(mobile.publications).toHaveLength(0)
    expect(mobile.spawns).toHaveLength(0)
  })

  it('materializes push target exactly once for matching owned-mobile create and preserves ordinary create', async () => {
    const matched = makeTargetBackedHarness({ initialInstanceId: 'inst-original' })
    await matched.owned.create(matched.worktreeId, false, undefined, { expectedCheckout })
    await flushMicrotasks()
    expect(matched.createTerminalCalls).toHaveLength(1)
    expect(matched.publications).toHaveLength(1)
    expect(matched.spawns).toHaveLength(1)
    expect(materializeWorktreePushTargetRemote).toHaveBeenCalledTimes(1)

    materializeWorktreePushTargetRemote.mockClear()
    const ordinary = makeTargetBackedHarness({ initialInstanceId: 'inst-original' })
    await ordinary.creation.create(`id:${ordinary.worktreeId}`)
    await flushMicrotasks()
    expect(ordinary.publications).toHaveLength(1)
    expect(ordinary.spawns).toHaveLength(1)
    expect(materializeWorktreePushTargetRemote).toHaveBeenCalledTimes(1)
  })

  it('skips push-target materialization on refused workspace resume and materializes once on match', async () => {
    const makeResume = (h: ReturnType<typeof makeTargetBackedHarness>) =>
      new WorkspaceAgentSessionResume({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal claim covers resume flow.
        claims: { claim: () => ({ bind: () => {}, settleFailure: () => {} }) } as never,
        resolveLaunchScope: (selector, options) =>
          h.resolveLaunchScope(selector, undefined, { wslUserAct: true, ...options }),
        isLiveInAnotherPane: async () => false,
        getSession: () => null,
        isPaneOwnedRecord: () => true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal resume command covers flow.
        resolveResumeCommand: () =>
          ({
            command: 'claude --resume synthetic-session',
            env: {},
            startupCommandDelivery: 'provider',
            launchConfig: undefined,
            launchAgent: 'claude',
            launchRuntime: undefined,
            resumeProviderSession: { key: 'session_id', id: 'synthetic-session' }
          }) as never,
        claimSleepRecord: async () => true,
        createTerminal: (id, launch) => {
          h.createTerminalCalls.push({ id, launch })
          return h.owned.create(id, false, undefined, launch)
        }
      })

    const request = {
      agent: 'claude' as const,
      providerSession: { key: 'session_id', id: 'synthetic-session' },
      captureHostId: 'local' as const,
      mutationId: 'mut-resume',
      expectedCheckout
    }

    const replaced = makeTargetBackedHarness({ initialInstanceId: 'inst-replaced' })
    const refused = await makeResume(replaced).resume(replaced.worktreeId, request)
    await flushMicrotasks()
    expect(refused).toEqual({ ok: false, reason: 'checkout_identity_changed' })
    expect(materializeWorktreePushTargetRemote).not.toHaveBeenCalled()
    expect(replaced.metaWrites).toHaveLength(0)
    expect(replaced.createTerminalCalls).toHaveLength(0)
    expect(replaced.publications).toHaveLength(0)
    expect(replaced.tabPublications).toHaveLength(0)
    expect(replaced.spawns).toHaveLength(0)

    materializeWorktreePushTargetRemote.mockClear()
    const matched = makeTargetBackedHarness({ initialInstanceId: 'inst-original' })
    const resumed = await makeResume(matched).resume(matched.worktreeId, request)
    await flushMicrotasks()
    expect(resumed).toMatchObject({ ok: true, ptyId: 'pty-push-1' })
    expect(matched.createTerminalCalls).toHaveLength(1)
    expect(matched.publications).toHaveLength(1)
    expect(matched.tabPublications).toHaveLength(1)
    expect(matched.spawns).toHaveLength(1)
    expect(materializeWorktreePushTargetRemote).toHaveBeenCalledTimes(1)
  })
})
