import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import {
  pairedRuntimeConnectionFromOffer,
  pairedRuntimeConnectionIdentity
} from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  OrchestrationWorkerApprovalEntry,
  OrchestrationWorkerApprovalsFrame
} from '../../../../../shared/orchestration/orchestration-crew'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalRecords } from '../../../terminal/records/terminal-records-contract'
import { OrcaRuntimeRpcServer } from '../../../rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { STATUS_METHODS } from '../../../rpc/methods/host-management/status'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../rpc/callers/rpc-caller-identity'
import { OrchestrationDb } from '../../db/orchestration-db'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { ClaudePermissionVerdict } from '../../../../agent-hooks/server/claude/claude-permission-hook-hold'
import { subscribeOrchestrationWorkerApprovals } from '../../crew/runtime-crew-read-model'
import {
  approvalReportId,
  sendWorkerReport
} from '../../workers/turn-stops/worker-turn-stop-report'
import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentTransport
} from '../environment-transport'
import { getRemoteOwnedQuestion } from '../../db/remote-owned/remote-dispatch-records'

const CHAT_SESSION_ID = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const CHAT_PARTY = formatOrcaSessionAddress(CHAT_SESSION_ID)
const REMOTE_ENV_ID = 'env_remote_pair_1'
const REMOTE_SERVER_NAME = 'Remote Studio'
const WORKER_HANDLE = 'term_stub_worker_1'
const WORKER_PANE = 'tab_stub:leaf_stub_1'
const WORKER_PTY_ID = 'pty_stub_1'
const DIALOG_SCREEN = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', 'Esc to cancel']

type PromptDecision = ClaudePermissionVerdict

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function createPairedApprovalRig() {
  const root = mkdtempSync(join(tmpdir(), 'orca-remote-approval-'))
  const remoteDir = join(root, 'remote')
  mkdirSync(remoteDir, { recursive: true })
  const localDb = new OrchestrationDb(join(root, 'local.db'))
  const remoteDb = new OrchestrationDb(join(root, 'remote.db'))

  let currentScreen: readonly string[] = DIALOG_SCREEN
  const remoteRuntime = new OrcaRuntimeService()
  remoteRuntime.parts.crew.setOrchestrationDb(remoteDb)
  vi.spyOn(remoteRuntime.parts.host, 'readMachineName').mockReturnValue(REMOTE_SERVER_NAME)
  vi.spyOn(remoteRuntime.parts.records, 'getTerminalHandleForPaneKey').mockImplementation(
    (paneKey) => (paneKey === WORKER_PANE ? WORKER_HANDLE : null)
  )
  vi.spyOn(remoteRuntime.parts.records, 'getTerminalProcessIncarnation').mockImplementation(
    (handle) => (handle === WORKER_HANDLE ? 'inc_stub_1' : null)
  )
  vi.spyOn(remoteRuntime.parts.records, 'getPtyRecordForPaneKey').mockImplementation((paneKey) =>
    paneKey === WORKER_PANE
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminalWorkerApprovals reads only ptyId, connectionId, and isWsl.
        ({
          ptyId: WORKER_PTY_ID,
          connectionId: null,
          isWsl: false
        } as unknown as NonNullable<ReturnType<TerminalRecords['getPtyRecordForPaneKey']>>)
      : null
  )
  vi.spyOn(remoteRuntime.parts.screens.trustedScreens, 'read').mockImplementation((ptyId) =>
    ptyId === WORKER_PTY_ID ? { lines: currentScreen } : null
  )

  const remoteServer = new OrcaRuntimeRpcServer({
    runtime: remoteRuntime,
    userDataPath: remoteDir,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...ORCHESTRATION_METHODS]
  })
  await remoteServer.start()

  const offer = remoteServer.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Local Desktop'
  })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const connection = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
  const peers = pairedOrchestrationPeers(
    connection.hostPublicKeyB64,
    pairedRuntimeConnectionIdentity(connection)
  )

  const sentApprovalEnvelopes: {
    method: string
    hasPeerRun: boolean
    coordinatorApprovalsEnabled?: boolean
  }[] = []
  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => ({
      environmentId: REMOTE_ENV_ID,
      name: REMOTE_SERVER_NAME,
      ...peers,
      pairingRevision: 1
    }),
    list: async () => [{ environmentId: REMOTE_ENV_ID, name: REMOTE_SERVER_NAME }],
    hasEnvironment: async (id) => id === REMOTE_ENV_ID,
    call: (_selector, method, params, timeoutMs, envelope, _expectedRev, send) => {
      if (method === 'orchestration.approvalAnswer') {
        sentApprovalEnvelopes.push({
          method,
          hasPeerRun: envelope?.orchestrationPeerRun !== undefined,
          ...(envelope?.orchestrationPeerRun?.coordinatorApprovalsEnabled !== undefined
            ? {
                coordinatorApprovalsEnabled:
                  envelope.orchestrationPeerRun.coordinatorApprovalsEnabled
              }
            : {})
        })
      }
      return sendRemoteRuntimeRequestOnSocket(
        connection,
        method,
        params,
        timeoutMs ?? 15_000,
        envelope,
        undefined,
        send?.signal,
        ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
        undefined,
        send?.prepareRequest,
        undefined,
        send?.prepareGuard
      )
    }
  }

  const localRuntime = new OrcaRuntimeService(null, undefined, {
    orchestrationEnvironmentTransport: transport
  })
  localRuntime.parts.crew.setOrchestrationDb(localDb)
  vi.spyOn(localRuntime.parts.host, 'readMachineName').mockReturnValue('Local Desktop')
  vi.spyOn(localRuntime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)

  const localDispatcher = new RpcDispatcher({
    runtime: localRuntime,
    methods: ORCHESTRATION_METHODS
  })

  cleanups.push(async () => {
    localRuntime.parts.orchestration.stopOrchestrationFederationRelay()
    await remoteServer.stop().catch(() => {})
    localDb.close()
    remoteDb.close()
    rmSync(root, { recursive: true, force: true })
  })

  // Start subscribed before any remote worker exists, matching an already-open local chat.
  let cards: OrchestrationWorkerApprovalEntry[] = []
  let pending: OrchestrationWorkerApprovalEntry[] | undefined
  const waiters = new Set<() => void>()
  const waitForCard = (
    match: (card: OrchestrationWorkerApprovalEntry) => boolean
  ): Promise<OrchestrationWorkerApprovalEntry> => {
    const existing = cards.find(match)
    if (existing) {
      return Promise.resolve(existing)
    }
    return new Promise((resolve) => {
      const check = (): void => {
        const found = cards.find(match)
        if (found) {
          waiters.delete(check)
          resolve(found)
        }
      }
      waiters.add(check)
    })
  }
  const unsubscribe = subscribeOrchestrationWorkerApprovals(
    localRuntime.parts.crew,
    CHAT_PARTY,
    (frame: OrchestrationWorkerApprovalsFrame) => {
      if (frame.type === 'begin') {
        pending = []
      } else if (frame.type === 'approval') {
        pending?.push(frame.entry)
      } else if (frame.type === 'complete' && pending) {
        cards = pending
        pending = undefined
        for (const check of waiters) {
          check()
        }
      }
    }
  )
  cleanups.push(unsubscribe)

  // Seed local Run + remote worker placement, plus corresponding peer Run + worker on remote host.
  const localRun = localDb.runs.createRun({
    objective: 'Paired worker approval proof',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT_SESSION_ID
  })
  const env = await localRuntime.parts.orchestration.resolveOrchestrationWorkerServer(REMOTE_ENV_ID)
  const link = openRemoteRunLink(localDb, localRun.id, env)
  const peerRun = remoteDb.peerRuns.admitPeerRun({
    peerFingerprint: peers.homePeerFingerprint,
    peerRun: {
      runId: localRun.id,
      conversationId: link.conversation_id,
      label: 'Local Desktop'
    }
  })
  const remoteTask = remoteDb.tasks.createTask({
    runId: peerRun.run_id,
    spec: 'Run verification script on remote computer'
  })
  const remoteDispatch = remoteDb.dispatches.createDispatchContext({
    taskId: remoteTask.id,
    assigneeHandle: WORKER_HANDLE,
    assigneePaneKey: WORKER_PANE,
    processIncarnation: 'inc_stub_1',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })

  reserveRemotePlacement(localDb, {
    link,
    taskId: remoteTask.id,
    requestKey: 'req_start_1',
    create: { spec: 'Run verification script on remote computer' },
    creator: { kind: 'session', orcaSessionId: CHAT_SESSION_ID }
  })
  recordRemoteStart(localDb, {
    conversationId: link.conversation_id,
    taskId: remoteTask.id,
    dispatchId: remoteDispatch.id,
    requestKey: 'req_start_1',
    peerRunId: peerRun.run_id,
    agent: 'claude'
  })

  localRuntime.parts.mail.ensureOrchestrationPeerMailRelay(REMOTE_ENV_ID)

  const triggerRemoteApproval = async (
    toolUseId: string,
    command: string
  ): Promise<{ approvalId: string; answered: Promise<PromptDecision> }> => {
    currentScreen = DIALOG_SCREEN
    const decided = Promise.withResolvers<PromptDecision>()
    // Terminal approval cards are off on a native Windows host, so the worker's host is POSIX here.
    const { platform } = process
    let admitted: boolean
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    try {
      admitted = remoteRuntime.parts.workers.terminalWorkerApprovals.admit({
        event: {
          paneKey: WORKER_PANE,
          connectionId: null,
          toolUseId,
          hookEventName: 'PermissionRequest',
          providerSession: {
            key: 'session_id',
            id: 'stub_session_1',
            transcriptPath: join(remoteDir, 'stub-transcript.jsonl')
          },
          payload: { state: 'blocked', prompt: '', toolName: 'Bash', toolInput: command }
        },
        promptId: `prompt_${toolUseId}`,
        openChannel: () => ({
          answer: async (decision) => {
            if (decision) {
              // Stub worker continues on Allow (dialog leaves) or records hook deny in transcript on Deny.
              currentScreen =
                decision.behavior === 'allow' ? [`Running: ${command}`] : [`Denied: ${command}`]
              if (decision.behavior === 'deny') {
                appendFileSync(
                  join(remoteDir, 'stub-transcript.jsonl'),
                  `${[
                    JSON.stringify({
                      type: 'attachment',
                      attachment: {
                        type: 'hook_permission_decision',
                        decision: 'deny',
                        toolUseID: toolUseId
                      }
                    }),
                    JSON.stringify({
                      message: {
                        content: [
                          {
                            type: 'tool_result',
                            tool_use_id: toolUseId,
                            is_error: true,
                            content: decision.message ?? ''
                          }
                        ]
                      }
                    })
                  ].join('\n')}\n`
                )
              }
              decided.resolve(decision)
            }
            return true
          },
          onEnd: () => {}
        })
      })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
    expect(admitted).toBe(true)
    const approval = await remoteRuntime.parts.workers.terminalWorkerApprovals.takeOpenApproval(
      WORKER_PANE,
      remoteDispatch.id
    )
    if (!approval) {
      throw new Error(`Expected open approval for ${toolUseId}`)
    }
    remoteRuntime.parts.workers.terminalWorkerApprovals.markReported(approval.approvalId)
    const sent = sendWorkerReport(
      remoteDb,
      { kind: 'local', dispatch: remoteDispatch },
      {
        from: WORKER_HANDLE,
        reason: 'needs-input',
        lastOutput: undefined,
        approval
      },
      approvalReportId(remoteDispatch.id, approval.approvalId),
      {
        getDb: () => remoteDb,
        isWaitingForMail: () => false,
        notify: (handle, type) => remoteRuntime.parts.mail.notifyMessageArrived(handle, type)
      }
    )
    expect(sent).toBe(true)
    return { approvalId: approval.approvalId, answered: decided.promise }
  }

  return {
    localDb,
    remoteDb,
    localRuntime,
    remoteRuntime,
    localRun,
    link,
    connection,
    localDispatcher,
    remoteDispatch,
    sentApprovalEnvelopes,
    getCards: () => cards,
    waitForCard,
    triggerRemoteApproval
  }
}

describe('remote-owned worker approval cards across real E2EE pairing', () => {
  it('shows the card in the local chat, lets a person Allow or Deny, and still blocks CLI agent Allow', async () => {
    const rig = await createPairedApprovalRig()
    expect(rig.getCards()).toEqual([])

    // 1. Remote worker stops for approval -> card shows in the already-open local chat.
    const first = await rig.triggerRemoteApproval('toolu_allow_1', 'pnpm test')
    const openFirst = await rig.waitForCard(
      (c) => c.approval.approvalId === first.approvalId && c.approval.state === 'open'
    )
    expect(openFirst.worker.hostLabel).toBe(REMOTE_SERVER_NAME)
    expect(openFirst.worker.openTarget).toBeUndefined()
    expect(openFirst.worker.agentKind).toBe('claude')

    // 2. Person clicks Allow in local desktop window -> accepted on remote host, worker continues, card closes.
    const allowRes = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_allow_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: first.approvalId,
          decision: 'allow'
        }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    expect(allowRes).toMatchObject({ ok: true })
    expect(await first.answered).toEqual({ behavior: 'allow' })

    const closedFirst = await rig.waitForCard(
      (c) => c.approval.approvalId === first.approvalId && c.approval.state === 'answered'
    )
    expect(closedFirst.approval.outcome).toMatchObject({ by: 'person', decision: 'allow' })

    // 3. Second prompt -> person clicks Deny -> remote worker gets denied and card closes as person.
    const second = await rig.triggerRemoteApproval('toolu_deny_1', 'rm -rf dist')
    await rig.waitForCard(
      (c) => c.approval.approvalId === second.approvalId && c.approval.state === 'open'
    )
    const denyRes = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_deny_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: second.approvalId,
          decision: 'deny',
          reason: 'Denied by the owner.'
        }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    expect(denyRes).toMatchObject({ ok: true })
    expect(await second.answered).toEqual({ behavior: 'deny', message: 'Denied by the owner.' })

    const closedSecond = await rig.waitForCard(
      (c) => c.approval.approvalId === second.approvalId && c.approval.state === 'answered'
    )
    expect(closedSecond.approval.outcome).toMatchObject({ by: 'person', decision: 'deny' })

    // 4. Local CLI agent is still refused on Allow, and its Deny still carries orchestrationPeerRun.
    const third = await rig.triggerRemoteApproval('toolu_cli_1', 'git push')
    await rig.waitForCard(
      (c) => c.approval.approvalId === third.approvalId && c.approval.state === 'open'
    )
    const cliAllow = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_cli_allow_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: third.approvalId,
          decision: 'allow'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(cliAllow.ok).toBe(false)
    if (!cliAllow.ok) {
      expect(cliAllow.error.code).toBe('approval_requires_person')
    }

    const cliDeny = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_cli_deny_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: third.approvalId,
          decision: 'deny',
          reason: 'Do not push yet'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(cliDeny).toMatchObject({ ok: true })
    expect(await third.answered).toEqual({ behavior: 'deny', message: 'Do not push yet' })

    const closedThird = await rig.waitForCard(
      (c) => c.approval.approvalId === third.approvalId && c.approval.state === 'answered'
    )
    expect(closedThird.approval.outcome).toMatchObject({ by: 'coordinator', decision: 'deny' })

    // Person answers omitted orchestrationPeerRun (works with unmodified old remote hosts); CLI kept it.
    expect(rig.sentApprovalEnvelopes).toEqual([
      { method: 'orchestration.approvalAnswer', hasPeerRun: false },
      { method: 'orchestration.approvalAnswer', hasPeerRun: false },
      { method: 'orchestration.approvalAnswer', hasPeerRun: true }
    ])
  })

  it('lets a coordinator Allow a remote worker when only the coordinating computer switch is on', async () => {
    const rig = await createPairedApprovalRig()
    const localSwitch = vi.spyOn(
      rig.localRuntime.parts.orchestration,
      'coordinatorApprovalsEnabled'
    )
    const remoteSwitch = vi.spyOn(
      rig.remoteRuntime.parts.orchestration,
      'coordinatorApprovalsEnabled'
    )

    // 1. A's switch ON, B's switch OFF -> coordinator Allow with reason succeeds and delivers reason.
    localSwitch.mockReturnValue(true)
    remoteSwitch.mockReturnValue(false)
    const first = await rig.triggerRemoteApproval('toolu_coord_allow_1', 'pnpm check')
    await rig.waitForCard(
      (c) => c.approval.approvalId === first.approvalId && c.approval.state === 'open'
    )
    const coordAllow = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_coord_allow_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: first.approvalId,
          decision: 'allow',
          reason: 'Approved to run verification.'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(coordAllow).toMatchObject({
      ok: true,
      result: { decision: 'allow', reasonMessageId: expect.any(String) }
    })
    expect(await first.answered).toEqual({ behavior: 'allow' })
    const closedFirst = await rig.waitForCard(
      (c) => c.approval.approvalId === first.approvalId && c.approval.state === 'answered'
    )
    expect(closedFirst.approval.outcome).toMatchObject({
      by: 'coordinator',
      decision: 'allow',
      reason: 'Approved to run verification.'
    })
    if (coordAllow.ok) {
      const result = coordAllow.result
      const reasonId =
        result &&
        typeof result === 'object' &&
        'reasonMessageId' in result &&
        typeof result.reasonMessageId === 'string'
          ? result.reasonMessageId
          : null
      expect(reasonId && rig.remoteDb.inbox.getMessageById(reasonId)?.body).toBe(
        'Approved to run verification.'
      )
    }

    // 2. Both switches OFF -> coordinator Allow is refused, while a person's click is unchanged.
    localSwitch.mockReturnValue(false)
    remoteSwitch.mockReturnValue(false)
    const second = await rig.triggerRemoteApproval('toolu_both_off_1', 'pnpm build')
    await rig.waitForCard(
      (c) => c.approval.approvalId === second.approvalId && c.approval.state === 'open'
    )
    const refused = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_both_off_allow_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: second.approvalId,
          decision: 'allow',
          reason: 'Trying without switch.'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.error.code).toBe('approval_requires_person')
    }
    const personAllow = await rig.localDispatcher.dispatch(
      {
        id: 'rpc_person_allow_unchanged_1',
        authToken: '',
        method: 'orchestration.approvalAnswer',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: {
          dispatch: rig.remoteDispatch.id,
          prompt: second.approvalId,
          decision: 'allow'
        }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    expect(personAllow).toMatchObject({ ok: true })
    expect(await second.answered).toEqual({ behavior: 'allow' })
    const closedSecond = await rig.waitForCard(
      (c) => c.approval.approvalId === second.approvalId && c.approval.state === 'answered'
    )
    expect(closedSecond.approval.outcome).toMatchObject({ by: 'person', decision: 'allow' })

    // 3. Old A sends no coordinatorApprovalsEnabled flag -> new B falls back to B's own switch.
    const third = await rig.triggerRemoteApproval('toolu_old_a_1', 'pnpm lint')
    await rig.waitForCard(
      (c) => c.approval.approvalId === third.approvalId && c.approval.state === 'open'
    )
    const oldPeerRun = {
      runId: rig.localRun.id,
      conversationId: rig.link.conversation_id,
      label: 'Local Desktop'
    }
    const oldRefused = await sendRemoteRuntimeRequestOnSocket(
      rig.connection,
      'orchestration.approvalAnswer',
      {
        dispatch: rig.remoteDispatch.id,
        prompt: third.approvalId,
        decision: 'allow',
        reason: 'Old A while B is off.'
      },
      15_000,
      {
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationPeerRun: oldPeerRun
      },
      undefined,
      undefined,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
    expect(oldRefused).toMatchObject({
      ok: false,
      error: { code: 'approval_requires_person' }
    })

    remoteSwitch.mockReturnValue(true)
    const oldAccepted = await sendRemoteRuntimeRequestOnSocket(
      rig.connection,
      'orchestration.approvalAnswer',
      {
        dispatch: rig.remoteDispatch.id,
        prompt: third.approvalId,
        decision: 'allow',
        reason: 'Old A while B is on.'
      },
      15_000,
      {
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationPeerRun: oldPeerRun
      },
      undefined,
      undefined,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
    expect(oldAccepted).toMatchObject({ ok: true, result: { decision: 'allow' } })
    expect(await third.answered).toEqual({ behavior: 'allow' })

    expect(rig.sentApprovalEnvelopes).toEqual([
      {
        method: 'orchestration.approvalAnswer',
        hasPeerRun: true,
        coordinatorApprovalsEnabled: true
      },
      { method: 'orchestration.approvalAnswer', hasPeerRun: false }
    ])
  })
})

describe('sender not verified on a call forwarded to a paired server', () => {
  const PROVEN = { terminalHandle: 'term_coord', paneKey: 'tab_c:leaf_c', launchToken: 'secret' }

  it.each([
    { caller: 'a terminal this Orca can prove', evidence: PROVEN, mark: 0 },
    { caller: 'a caller this Orca does not know', evidence: undefined, mark: 1 }
  ])('marks send, reply and the approval reason by caller: $caller', async ({ evidence, mark }) => {
    const rig = await createPairedApprovalRig()
    vi.spyOn(
      rig.localRuntime.parts.orchestration,
      'verifyOrchestrationCompatibilityCaller'
    ).mockImplementation((claim) =>
      claim?.launchToken === 'secret'
        ? {
            hostScope: { kind: 'local', hostId: 'local' },
            terminalHandle: PROVEN.terminalHandle,
            paneKey: PROVEN.paneKey,
            processIncarnation: 'inc_coord',
            launchTokenHash: 'hash'
          }
        : null
    )
    vi.spyOn(rig.localRuntime.parts.orchestration, 'coordinatorApprovalsEnabled').mockReturnValue(
      true
    )
    // A reply must come from the Run's coordinator, so make that a terminal.
    rig.localDb.db
      .prepare(
        `UPDATE runs SET coordinator_handle = ?, coordinator_pane_key = ?,
           coordinator_orca_session_id = NULL WHERE id = ?`
      )
      .run(PROVEN.terminalHandle, PROVEN.paneKey, rig.localRun.id)
    vi.spyOn(rig.localRuntime.parts.records, 'getTerminalPaneKey').mockReturnValue(PROVEN.paneKey)
    const call = async (method: string, params: Record<string, unknown>) => {
      const response = await rig.localDispatcher.dispatch(
        {
          id: method,
          authToken: '',
          method,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
          orchestrationCompatibilityEvidence: evidence,
          params: { from: PROVEN.terminalHandle, ...params }
        },
        { caller: LOCAL_CLI_RPC_CALLER }
      )
      expect(response.ok ? 'ok' : response.error.message).toBe('ok')
    }
    const stored = (body: string) =>
      rig.remoteDb.db.prepare('SELECT sender_unverified FROM messages WHERE body = ?').get(body)

    await call('orchestration.send', {
      to: `dispatch:${rig.remoteDispatch.id}`,
      subject: 's',
      body: 'forwarded send'
    })
    expect(stored('forwarded send')).toEqual({ sender_unverified: mark })

    const asked = rig.remoteDb.questions.createQuestion({
      runId: rig.remoteDispatch.run_id,
      dispatchId: rig.remoteDispatch.id,
      askerHandle: WORKER_HANDLE,
      question: 'Which way?'
    })
    await vi.waitFor(
      () => expect(getRemoteOwnedQuestion(rig.localDb, asked.message.id)).toBeDefined(),
      { timeout: 10_000 }
    )
    await call('orchestration.reply', { id: asked.message.id, body: 'forwarded reply' })
    expect(stored('forwarded reply')).toEqual({ sender_unverified: mark })

    const prompt = await rig.triggerRemoteApproval('toolu_reason_1', 'pnpm check')
    await call('orchestration.approvalAnswer', {
      dispatch: rig.remoteDispatch.id,
      prompt: prompt.approvalId,
      decision: 'allow',
      reason: 'forwarded reason'
    })
    expect(stored('forwarded reason')).toEqual({ sender_unverified: mark })
  })
})
