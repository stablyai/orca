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
import type { ClaudePermissionVerdict } from '../../../../agent-hooks/server/claude-permission-hook-hold'
import { readCrewAssignmentIds } from '../../crew/crew-query'
import { subscribeOrchestrationWorkerApprovals } from '../../crew/runtime-crew-read-model'
import {
  approvalReportId,
  sendWorkerReport
} from '../../workers/turn-stops/worker-turn-stop-report'
import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentTransport
} from '../environment-transport'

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

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function createPairedApprovalRig() {
  const root = mkdtempSync(join(tmpdir(), 'orca-remote-approval-'))
  const remoteDir = join(root, 'remote')
  mkdirSync(remoteDir, { recursive: true })
  const localDb = new OrchestrationDb(join(root, 'local.db'))
  const remoteDb = new OrchestrationDb(join(root, 'remote.db'))

  let currentScreen: readonly string[] = DIALOG_SCREEN
  const remoteRuntime = new OrcaRuntimeService()
  remoteRuntime.setOrchestrationDb(remoteDb)
  vi.spyOn(remoteRuntime, 'readMachineName').mockReturnValue(REMOTE_SERVER_NAME)
  vi.spyOn(remoteRuntime, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
    paneKey === WORKER_PANE ? WORKER_HANDLE : null
  )
  vi.spyOn(remoteRuntime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
    handle === WORKER_HANDLE ? 'inc_stub_1' : null
  )
  vi.spyOn(remoteRuntime, 'getPtyRecordForPaneKey').mockImplementation((paneKey) =>
    paneKey === WORKER_PANE
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminalWorkerApprovals reads only ptyId, connectionId, and isWsl.
        ({
          ptyId: WORKER_PTY_ID,
          connectionId: null,
          isWsl: false
        } as unknown as NonNullable<ReturnType<OrcaRuntimeService['getPtyRecordForPaneKey']>>)
      : null
  )
  vi.spyOn(remoteRuntime, 'readCurrentTrustedScreen').mockImplementation((ptyId) =>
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

  const sentApprovalEnvelopes: { method: string; hasPeerRun: boolean }[] = []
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
          hasPeerRun: envelope?.orchestrationPeerRun !== undefined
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
  localRuntime.setOrchestrationDb(localDb)
  vi.spyOn(localRuntime, 'readMachineName').mockReturnValue('Local Desktop')
  vi.spyOn(localRuntime, 'getTerminalHandleForPaneKey').mockReturnValue(null)

  const localDispatcher = new RpcDispatcher({
    runtime: localRuntime,
    methods: ORCHESTRATION_METHODS
  })

  cleanups.push(async () => {
    localRuntime.stopOrchestrationFederationRelay()
    await remoteServer.stop().catch(() => {})
    localDb.close()
    remoteDb.close()
    rmSync(root, { recursive: true, force: true })
  })

  // Start subscribed before any remote worker exists, matching an already-open local chat.
  let cards: OrchestrationWorkerApprovalEntry[] = []
  let pending: OrchestrationWorkerApprovalEntry[] | undefined
  const unsubscribe = subscribeOrchestrationWorkerApprovals(
    localRuntime,
    CHAT_PARTY,
    (frame: OrchestrationWorkerApprovalsFrame) => {
      if (frame.type === 'begin') {
        pending = []
      } else if (frame.type === 'approval') {
        pending?.push(frame.entry)
      } else if (frame.type === 'complete' && pending) {
        cards = pending
        pending = undefined
      }
    }
  )
  cleanups.push(unsubscribe)

  // Seed local Run + remote worker placement, plus corresponding peer Run + worker on remote host.
  const localRun = localDb.createRun({
    objective: 'Paired worker approval proof',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT_SESSION_ID
  })
  const server = await localRuntime.resolveOrchestrationWorkerServer(REMOTE_ENV_ID)
  const link = openRemoteRunLink(localDb, localRun.id, server)
  const peerRun = remoteDb.admitPeerRun({
    peerFingerprint: peers.homePeerFingerprint,
    peerRun: {
      runId: localRun.id,
      conversationId: link.conversation_id,
      label: 'Local Desktop'
    }
  })
  const remoteTask = remoteDb.createTask({
    runId: peerRun.run_id,
    spec: 'Run verification script on remote computer'
  })
  const remoteDispatch = remoteDb.createDispatchContext({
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

  localRuntime.ensureOrchestrationPeerMailRelay(REMOTE_ENV_ID)

  const triggerRemoteApproval = async (
    toolUseId: string,
    command: string
  ): Promise<{ approvalId: string; answered: Promise<PromptDecision> }> => {
    currentScreen = DIALOG_SCREEN
    const decided = Promise.withResolvers<PromptDecision>()
    const admitted = remoteRuntime.terminalWorkerApprovals.admit({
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
    expect(admitted).toBe(true)
    const approval = await remoteRuntime.terminalWorkerApprovals.takeOpenApproval(
      WORKER_PANE,
      remoteDispatch.id
    )
    if (!approval) {
      throw new Error(`Expected open approval for ${toolUseId}`)
    }
    remoteRuntime.terminalWorkerApprovals.markReported(approval.approvalId)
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
        notify: (handle, type) => remoteRuntime.notifyMessageArrived(handle, type)
      }
    )
    expect(sent).toBe(true)
    return { approvalId: approval.approvalId, answered: decided.promise }
  }

  return {
    localDb,
    remoteDb,
    localDispatcher,
    remoteDispatch,
    sentApprovalEnvelopes,
    getCards: () => cards,
    triggerRemoteApproval
  }
}

describe('remote-owned worker approval cards across real E2EE pairing', () => {
  it('shows the card in the local chat, lets a person Allow or Deny, and still blocks CLI agent Allow', async () => {
    const rig = await createPairedApprovalRig()
    expect(rig.getCards()).toEqual([])

    // 1. Remote worker stops for approval -> card shows in the already-open local chat.
    const first = await rig.triggerRemoteApproval('toolu_allow_1', 'pnpm test')
    const openFirst = await waitFor(
      () =>
        rig
          .getCards()
          .find((c) => c.approval.approvalId === first.approvalId && c.approval.state === 'open'),
      'open approval card for Allow'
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

    const closedFirst = await waitFor(
      () =>
        rig
          .getCards()
          .find(
            (c) => c.approval.approvalId === first.approvalId && c.approval.state === 'answered'
          ),
      'answered Allow receipt'
    )
    expect(closedFirst.approval.outcome).toMatchObject({ by: 'person', decision: 'allow' })

    // 3. Second prompt -> person clicks Deny -> remote worker gets denied and card closes as person.
    const second = await rig.triggerRemoteApproval('toolu_deny_1', 'rm -rf dist')
    await waitFor(
      () =>
        rig
          .getCards()
          .find((c) => c.approval.approvalId === second.approvalId && c.approval.state === 'open'),
      'open approval card for Deny'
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

    const closedSecond = await waitFor(
      () =>
        rig
          .getCards()
          .find(
            (c) => c.approval.approvalId === second.approvalId && c.approval.state === 'answered'
          ),
      'answered Deny receipt'
    )
    expect(closedSecond.approval.outcome).toMatchObject({ by: 'person', decision: 'deny' })

    // 4. Local CLI agent is still refused on Allow, and its Deny still carries orchestrationPeerRun.
    const third = await rig.triggerRemoteApproval('toolu_cli_1', 'git push')
    await waitFor(
      () =>
        rig
          .getCards()
          .find((c) => c.approval.approvalId === third.approvalId && c.approval.state === 'open'),
      'open approval card for CLI check'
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

    const closedThird = await waitFor(
      () =>
        rig
          .getCards()
          .find(
            (c) => c.approval.approvalId === third.approvalId && c.approval.state === 'answered'
          ),
      'answered CLI Deny receipt'
    )
    expect(closedThird.approval.outcome).toMatchObject({ by: 'coordinator', decision: 'deny' })

    // Person answers omitted orchestrationPeerRun (works with unmodified old remote hosts); CLI kept it.
    expect(rig.sentApprovalEnvelopes).toEqual([
      { method: 'orchestration.approvalAnswer', hasPeerRun: false },
      { method: 'orchestration.approvalAnswer', hasPeerRun: false },
      { method: 'orchestration.approvalAnswer', hasPeerRun: true }
    ])
  })

  it('closes an open remote approval card when the remote worker ends without answering', async () => {
    const rig = await createPairedApprovalRig()
    const pending = await rig.triggerRemoteApproval('toolu_ended_1', 'npm publish')

    await waitFor(
      () =>
        rig
          .getCards()
          .find((c) => c.approval.approvalId === pending.approvalId && c.approval.state === 'open'),
      'open approval card before worker exit'
    )

    // Worker fails on remote host without sending a closing approval report; state relay closes the card.
    rig.remoteDb.failDispatch(rig.remoteDispatch.id, 'worker exited')

    const closed = await waitFor(
      () =>
        rig
          .getCards()
          .find(
            (c) => c.approval.approvalId === pending.approvalId && c.approval.state === 'answered'
          ),
      'worker-ended closed receipt'
    )
    expect(closed.approval.outcome).toMatchObject({ by: 'worker-ended', decision: null })
    expect(readCrewAssignmentIds(rig.localDb, [rig.remoteDispatch.id])).toMatchObject([
      { id: rig.remoteDispatch.id, host_label: REMOTE_SERVER_NAME, status: 'failed' }
    ])
  })
})
