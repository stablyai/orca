import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { buildAgentStartupPlan } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { tokenizeStartupCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { buildSleepingAgentLaunchConfig } from '../../../../../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordWorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { partialRuntimeStore } from '../../../../../construction/test-context/runtime-store-partial-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'

function createFollowUpLaunchFixture() {
  const base = createWorkerReleaseFixture()
  const { db, runtime, activeRunId, call } = base
  let seq = 0
  const resumedCommands: string[] = []
  const ptyIdByHandle = new Map<string, string>()
  const exitListeners = new Map<string, () => void>()

  // Supply a minimal terminal-mode store and protected resume hooks so real resolveMobileSessionResumeCommand builds real resume commands.
  Object.assign(runtime, {
    store: {
      ...partialRuntimeStore({
        getSettings: () => ({
          agentCmdOverrides: {},
          disabledTuiAgents: [],
          nativeChatProviders: { claude: false, codex: false, opencode: false }
        })
      }),
      getWorkspaceSession: () => undefined
    },
    subscribeToPtyExit: (ptyId: string, onExit: () => void) => {
      exitListeners.set(ptyId, onExit)
      return () => {
        exitListeners.delete(ptyId)
      }
    },
    resolveTerminalWorkspaceLaunchScope: async () => ({
      id: 'repo::worktree',
      path: '/work/repo',
      connectionId: null,
      repo: null,
      folderWorkspace: null
    }),
    resolveAgentLaunchRuntime: () => ({
      platform: 'linux',
      pty: { shellOverride: null, terminalWindowsWslDistro: null }
    }),
    createRuntimeOwnedMobileSessionTerminal: async (
      _worktreeId: string,
      _activate: boolean,
      _presentation: unknown,
      opts: {
        command?: string
        identity: { tabId: string; leafId: string }
        onPtySpawnDispatched?: () => void
        onPtyCreated?: (ptyId: string) => void
      }
    ) => {
      seq += 1
      const handle = `term_worker_${seq}`
      const ptyId = `pty-resumed-${seq}`
      opts.onPtySpawnDispatched?.()
      opts.onPtyCreated?.(ptyId)
      ptyIdByHandle.set(handle, ptyId)
      if (opts.command) {
        resumedCommands.push(opts.command)
      }
      return {
        tab: {
          status: 'ready',
          ptyId,
          terminal: handle,
          parentTabId: opts.identity.tabId,
          leafId: opts.identity.leafId
        }
      }
    }
  })
  vi.spyOn(runtime, 'closeTerminal').mockImplementation(async (handle) => {
    const ptyId = ptyIdByHandle.get(handle)
    if (ptyId) {
      exitListeners.get(ptyId)?.()
      ptyIdByHandle.delete(handle)
    }
    return { handle, tabId: 'tab-worker', ptyKilled: true }
  })

  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    seq += 1
    return {
      handle: `term_worker_${seq}`,
      worktreeId: 'repo::worktree',
      title: options?.title ?? 'worker'
    }
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `tab_worker_${match[1]}:00000000-0000-4000-8000-${match[1].padStart(12, '0')}`
      : null
  })
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match ? `pty-worker-${match[1]}:11111111-1111-4111-8111-111111111111` : null
  })
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
    const paneKey = runtime.getTerminalPaneKey(handle)
    const processIncarnation = runtime.getTerminalProcessIncarnation(handle)
    if (!paneKey || !processIncarnation || handle === 'term_coord') {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
    return {
      terminalHandle: handle,
      paneKey,
      processIncarnation,
      hostScope: { kind: 'local', hostId: 'local' }
    } as never
  })
  vi.spyOn(runtime, 'waitForFreshWorkerComposer').mockImplementation(async (handle) => ({
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }))
  vi.spyOn(runtime, 'resolveOrchestrationAgentLauncher').mockImplementation((selector) =>
    selector === 'opencode' ? 'opencode' : undefined
  )

  async function startFinishedWorker(
    launch: { agent: TuiAgent; model?: string; effort?: string },
    resume?: { sessionId: string; agent?: TuiAgent; hookEffort?: string }
  ): Promise<{ taskId: string; dispatchId: string }> {
    const task = db.createTask({ spec: 'initial worker task', runId: activeRunId })
    const started = await call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      ...launch
    })
    if (!isStartReceipt(started)) {
      throw new Error('expected worker-start receipt')
    }
    if (started.state !== 'ready') {
      throw new Error(`expected ready start, got ${JSON.stringify(started)}`)
    }
    expect(
      db.settleWorkerReport({
        taskId: task.id,
        dispatchId: started.dispatchId,
        outcome: 'succeeded',
        result: 'done'
      }).action
    ).toBe('settled')
    if (resume) {
      const resource = db.getWorkerTerminalResourceByOwner(started.dispatchId)!
      const resumeAgent = resume.agent ?? launch.agent
      const plan = buildAgentStartupPlan({
        agent: launch.agent,
        prompt: '',
        allowEmptyPromptLaunch: true,
        cmdOverrides: {},
        platform: 'linux',
        shell: 'posix',
        ...(launch.model
          ? {
              sessionOptions: {
                model: launch.model,
                ...(launch.effort ? { effort: launch.effort } : {})
              },
              sessionOptionsOverrideAgentArgs: true
            }
          : {})
      })
      recordWorkerResumeSession(db, resource.id, {
        paneKey: resource.pane_key!,
        processIncarnation: resource.process_incarnation!,
        connectionId: null,
        agent: resumeAgent,
        providerSession: {
          key: 'session_id',
          id: resume.sessionId,
          ...(resume.hookEffort ? { effort: resume.hookEffort } : {})
        },
        launchConfig:
          resumeAgent === launch.agent && plan
            ? buildSleepingAgentLaunchConfig(plan.launchConfig)
            : undefined,
        observedAt: 0
      })
    }
    await expect(
      call('orchestration.workerRelease', { dispatch: started.dispatchId })
    ).resolves.toMatchObject({ state: 'released' })
    return { taskId: task.id, dispatchId: started.dispatchId }
  }

  function sendFollowUp(dispatchId: string, body = 'Second round') {
    return call('orchestration.send', {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Follow-up',
      body
    })
  }

  return {
    db,
    runtime,
    call,
    resumedCommands,
    startFinishedWorker,
    sendFollowUp
  }
}

describe('worker follow-up model and effort inheritance (#63365)', () => {
  let activeDb: ReturnType<typeof createFollowUpLaunchFixture>['db'] | null = null

  afterEach(() => {
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  it('inherits Codex model and effort across reopened and chained follow-ups', async () => {
    const { db, resumedCommands, startFinishedWorker, sendFollowUp, call } =
      createFollowUpLaunchFixture()
    activeDb = db
    const first = await startFinishedWorker(
      { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
      { sessionId: 'codex-thread-1' }
    )

    const followUp = await sendFollowUp(first.dispatchId)
    expect(followUp).toMatchObject({
      state: 'ready',
      delivery: 'reopened',
      followUpOf: first.dispatchId,
      launch: {
        requested: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
        effective: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
      }
    })
    expect(followUp).not.toHaveProperty('warning')
    if (!isStartReceipt(followUp)) {
      throw new Error('expected follow-up receipt')
    }
    const persisted: unknown = JSON.parse(
      db.getWorkerDispatch(followUp.dispatchId)?.start_options ?? '{}'
    )
    expect(persisted).toMatchObject({
      agent: 'codex',
      launch: {
        requested: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
        effective: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
      }
    })
    expect(resumedCommands).toHaveLength(1)
    const firstTokens = tokenizeStartupCommand(resumedCommands[0], 'posix')
    expect(firstTokens.ok && firstTokens.tokens).toEqual([
      'codex',
      '-c',
      'disable_paste_burst=true',
      '-m',
      'gpt-5.2-codex',
      '-c',
      'model_reasoning_effort=high',
      '-c',
      'check_for_update_on_startup=false',
      'resume',
      'codex-thread-1'
    ])

    // Settle and release the follow-up; a second follow-up in the chain must still inherit both.
    const followUpDispatch = db.getDispatchContextById(followUp.dispatchId)!
    expect(
      db.settleWorkerReport({
        taskId: followUpDispatch.task_id,
        dispatchId: followUp.dispatchId,
        outcome: 'succeeded',
        result: 'round two done'
      }).action
    ).toBe('settled')
    await expect(
      call('orchestration.workerRelease', { dispatch: followUp.dispatchId })
    ).resolves.toMatchObject({ state: 'released' })

    const chained = await sendFollowUp(followUp.dispatchId, 'Third round')
    expect(chained).toMatchObject({
      state: 'ready',
      delivery: 'reopened',
      followUpOf: followUp.dispatchId,
      launch: {
        requested: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
        effective: { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' }
      }
    })
    expect(resumedCommands).toHaveLength(2)
    const secondTokens = tokenizeStartupCommand(resumedCommands[1], 'posix')
    expect(secondTokens.ok && secondTokens.tokens).toEqual([
      'codex',
      '-c',
      'disable_paste_burst=true',
      '-m',
      'gpt-5.2-codex',
      '-c',
      'model_reasoning_effort=high',
      '-c',
      'check_for_update_on_startup=false',
      'resume',
      'codex-thread-1'
    ])
  })

  it('inherits Claude model and effort on reopened follow-up and on reopen fallback to fresh start', async () => {
    const { db, runtime, resumedCommands, startFinishedWorker, sendFollowUp } =
      createFollowUpLaunchFixture()
    activeDb = db
    const first = await startFinishedWorker(
      { agent: 'claude', model: 'opus', effort: 'high' },
      { sessionId: 'claude-sess-1', hookEffort: 'medium' }
    )

    const reopened = await sendFollowUp(first.dispatchId)
    expect(reopened).toMatchObject({
      state: 'ready',
      delivery: 'reopened',
      followUpOf: first.dispatchId,
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'high' },
        effective: { agent: 'claude', model: 'opus', effort: 'high' }
      }
    })
    expect(reopened).not.toHaveProperty('warning')
    expect(resumedCommands).toHaveLength(1)
    const tokens = tokenizeStartupCommand(resumedCommands[0], 'posix')
    expect(tokens.ok && tokens.tokens).toEqual([
      'claude',
      '--model',
      'opus',
      '--effort',
      'high',
      '--resume',
      'claude-sess-1'
    ])

    // When reopen refuses before spawning, the fresh fallback must still carry model and effort.
    const second = await startFinishedWorker(
      { agent: 'claude', model: 'opus', effort: 'high' },
      { sessionId: 'claude-sess-2' }
    )
    vi.spyOn(runtime, 'resumeAgentSessionInWorkspace').mockResolvedValueOnce({
      ok: false,
      reason: 'no_resume_command'
    })
    const createCountBefore = vi.mocked(runtime.createTerminal).mock.calls.length
    const fellBack = await sendFollowUp(second.dispatchId, 'Fallback round')
    expect(fellBack).toMatchObject({
      state: 'ready',
      delivery: 'started_fresh',
      followUpOf: second.dispatchId,
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'high' },
        effective: { agent: 'claude', model: 'opus', effort: 'high' }
      }
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[createCountBefore]?.[1]).toMatchObject({
      startupAgent: 'claude',
      launchPreferences: { model: 'opus', effort: 'high' }
    })
  })

  it('drops unsupported inherited preferences as a unit with a warning on reopened and fresh follow-ups', async () => {
    const { db, runtime, resumedCommands, startFinishedWorker, sendFollowUp } =
      createFollowUpLaunchFixture()
    activeDb = db
    const probe = vi
      .spyOn(runtime, 'probeOrchestrationOpenCodeModelLaunchSupport')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    // 1. OpenCode terminal reopen cannot verify resume model preferences -> drop with warning.
    const openCodeReopenWorker = await startFinishedWorker(
      { agent: 'opencode', model: 'anthropic/claude-sonnet-4-5' },
      { sessionId: 'oc-sess-1' }
    )
    const openCodeReopened = await sendFollowUp(openCodeReopenWorker.dispatchId)
    expect(openCodeReopened).toMatchObject({
      state: 'ready',
      delivery: 'reopened',
      followUpOf: openCodeReopenWorker.dispatchId,
      launch: {
        requested: { agent: 'opencode', model: null, effort: null },
        effective: { agent: 'opencode', model: null, effort: null }
      },
      warning:
        'not carrying over model anthropic/claude-sonnet-4-5 from the earlier worker: OpenCode resume preferences are not verified by this execution host.'
    })
    expect(resumedCommands).toHaveLength(1)
    expect(resumedCommands[0]).not.toContain('anthropic/claude-sonnet-4-5')

    // 2. OpenCode fresh follow-up where host probe now returns false -> drop with warning.
    const openCodeFreshWorker = await startFinishedWorker({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5'
    })
    const createCountBefore = vi.mocked(runtime.createTerminal).mock.calls.length
    const openCodeFresh = await sendFollowUp(openCodeFreshWorker.dispatchId)
    expect(openCodeFresh).toMatchObject({
      state: 'ready',
      delivery: 'started_fresh',
      followUpOf: openCodeFreshWorker.dispatchId,
      launch: {
        requested: { agent: 'opencode', model: null, effort: null },
        effective: { agent: 'opencode', model: null, effort: null }
      },
      warning:
        'not carrying over model anthropic/claude-sonnet-4-5 from the earlier worker: OpenCode cannot apply a model choice on this execution host. Use a fresh local terminal in an existing workspace, or omit --model.'
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[createCountBefore]?.[1]).not.toHaveProperty(
      'launchPreferences'
    )
    expect(probe).toHaveBeenCalledTimes(3)

    // 3. Incompatible model/effort pair on fresh follow-up -> drop both as a unit with warning.
    const claudeWorker = await startFinishedWorker({
      agent: 'claude',
      model: 'opus',
      effort: 'high'
    })
    db.db.prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?').run(
      JSON.stringify({
        agent: 'claude',
        launch: {
          requested: { agent: 'claude', model: 'haiku', effort: 'high' },
          effective: { agent: 'claude', model: 'haiku', effort: 'high' }
        }
      }),
      claudeWorker.dispatchId
    )
    const claudeCountBefore = vi.mocked(runtime.createTerminal).mock.calls.length
    const droppedPair = await sendFollowUp(claudeWorker.dispatchId)
    expect(droppedPair).toMatchObject({
      state: 'ready',
      delivery: 'started_fresh',
      followUpOf: claudeWorker.dispatchId,
      launch: {
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'claude', model: null, effort: null }
      },
      warning:
        'not carrying over model haiku / effort high from the earlier worker: Agent claude model haiku does not support effort high.'
    })
    expect(vi.mocked(runtime.createTerminal).mock.calls[claudeCountBefore]?.[1]).not.toHaveProperty(
      'launchPreferences'
    )
  })

  it('does not carry prior model and effort when the saved conversation belongs to a different agent', async () => {
    const { db, resumedCommands, startFinishedWorker, sendFollowUp } = createFollowUpLaunchFixture()
    activeDb = db
    const first = await startFinishedWorker(
      { agent: 'codex', model: 'gpt-5.2-codex', effort: 'high' },
      { sessionId: 'other-claude-sess', agent: 'claude' }
    )

    const followUp = await sendFollowUp(first.dispatchId)
    expect(followUp).toMatchObject({
      state: 'ready',
      delivery: 'reopened',
      followUpOf: first.dispatchId,
      launch: {
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'claude', model: null, effort: null }
      }
    })
    expect(followUp).not.toHaveProperty('warning')
    expect(resumedCommands).toHaveLength(1)
    expect(resumedCommands[0]).not.toContain('gpt-5.2-codex')
  })

  it("reports a reopened structured chat's own options rather than the dispatch's recorded pair", async () => {
    const { db, runtime, sendFollowUp } = createFollowUpLaunchFixture()
    activeDb = db
    const dshSession = testOrcaSessionId('9a41a4a2-2463-41db-a47d-1e63b470c7d1')
    const dshHandle = mintStructuredWorkerHandle()
    const visible = new Set<string>()
    const baseRecord = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: dshSession,
        claimStatus: 'released',
        ownerProcess: null,
        reservedSpawnToken: null
      })
    )
    const record = {
      ...baseRecord,
      provider: 'dsh' as const,
      location: { ...baseRecord.location, workspaceId: 'repo::worktree' },
      options: { model: 'deepseek-official/deepseek-v4-pro', effort: 'high' }
    }
    const host = {
      isSessionTabVisible: (id: string) => visible.has(id),
      revealSession: async (sessionId: string) => ({
        sessionId,
        workspaceId: 'repo::worktree',
        agent: 'dsh',
        readable: true
      }),
      send: async (_caller: unknown, request: { envelope: { clientOperationId: string } }) => ({
        ok: true,
        replayed: false,
        fence: 7,
        cursor: { epoch: 'test', sequence: 1 },
        value: {
          clientMessageId: request.envelope.clientOperationId,
          queued: { messageId: request.envelope.clientOperationId, position: 1, state: 'waiting' }
        }
      }),
      deps: {
        store: {
          getRecord: (id: string) => (id === dshSession ? record : null),
          getConversation: (id: string) =>
            id === dshSession ? agentSessionConversationView(record) : null,
          listConversations: () => [agentSessionConversationView(record)]
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured follow-up reopen reads only these host methods.
    setStructuredAgentSessionHost(host as never)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (input) => {
      visible.add(input.sessionId)
    })
    try {
      const runId = db.createRun({
        objective: 'Structured follow-up test Run',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey
      }).id
      const { dispatch } = db.createStartingWorkerDispatch({
        taskSpec: 'Earlier structured work',
        taskRunId: runId,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: coordinatorPaneKey },
        maxDepth: 3,
        startOptions: {
          agent: 'dsh',
          launch: {
            requested: {
              agent: 'dsh',
              model: 'deepseek-official/deepseek-v4-flash',
              effort: 'max'
            },
            effective: {
              agent: 'dsh',
              model: 'deepseek-official/deepseek-v4-flash',
              effort: 'max'
            }
          }
        },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: dshHandle,
        paneKey: mintStructuredWorkerPaneKey(dshSession),
        processIncarnation: structuredWorkerProcessIncarnation(dshSession),
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        worktreeId: 'repo::worktree',
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'created'
      })
      db.failWorkerStart(dispatch.id, 'dispatch_input', 'Prior attempt ended')

      const receipt = await sendFollowUp(dispatch.id, 'Continue structured work')
      expect(receipt).toMatchObject({
        state: 'ready',
        delivery: 'reopened',
        followUpOf: dispatch.id,
        launch: {
          requested: { agent: 'dsh', model: null, effort: null },
          effective: {
            agent: 'dsh',
            model: 'deepseek-official/deepseek-v4-pro',
            effort: 'high'
          }
        }
      })
      expect(receipt).not.toHaveProperty('warning')
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })
})
