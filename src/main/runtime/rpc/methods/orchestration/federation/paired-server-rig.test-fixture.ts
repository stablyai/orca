// Two real runtimes, a paired server and this computer, joined by a test transport the tests steer:
// whether the server can send asks, whether a ready connection exists, and what each pull carried.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import {
  ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION
} from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { listeningClients } from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import { getPairedServerAccess } from '../../../../orchestration/db/federation/paired-server-asks-store'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { PAIRED_SERVER_ASKS_METHODS } from '../../paired-server-asks/paired-server-asks-methods'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { DOCS_CHAT, RANGER_THREAD, withChat } from '../messaging/bot-recipient.test-fixture'

const PullParams = lazyZodSchema(() => z.record(z.string(), z.unknown()))
// The asker is a chat on the server; Docs is a bot on this computer.
export const ASKER = `orca_session_id:${RANGER_THREAD}`
export const DOCS_HOME = `orca_session_id:${DOCS_CHAT}`

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService; dispatcher: RpcDispatcher }

export function sessionCaller(address: string): OrchestrationSessionCaller {
  const id = address.slice('orca_session_id:'.length)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
  return {
    address,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: id,
    sessionId: id,
    workspaceId: 'w'
  } as OrchestrationSessionCaller
}

/** The computer's credential on the server, status reads to fail next, whether every call fails
 *  (unreachable), whether the server can send asks and a ready connection exists, and the pulls. */
type RigState = {
  pairing: string
  deviceId: string
  statusFailures: number
  offline: boolean
  refused: number
  capable: boolean
  connected: boolean
  /** The pairing store no longer holds the server. */
  removed?: boolean
  /** Holds a refused ready-only call until it settles. */
  refusing?: Promise<void>
  readyPullAnswered?: () => void
  pulls: Record<string, unknown>[]
}

function freshState(): RigState {
  return {
    pairing: 'fingerprint_a',
    deviceId: 'device_a',
    statusFailures: 0,
    offline: false,
    refused: 0,
    capable: true,
    connected: true,
    removed: false,
    refusing: undefined,
    readyPullAnswered: undefined,
    pulls: []
  }
}

/** Call inside a describe: a fresh pair of runtimes for each test. */
export function usePairedServerRig() {
  let dir: string
  let server: Side
  let computer: Side

  function openSide(
    name: string,
    machine: string,
    bots: ReturnType<typeof makeTestBot>[],
    transport?: OrchestrationEnvironmentTransport
  ): Side {
    const db = new OrchestrationDb(join(dir, `${name}.db`))
    const runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue(machine)
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue(bots)
    vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
      undefined
    )
    vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])
    runtime.parts.crew.setOrchestrationDb(db)
    return {
      db,
      runtime,
      dispatcher: new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    }
  }

  const state = freshState()
  const readyOnlyPulls: boolean[] = []
  const verified = new Set<(environmentId: string) => void>()
  const ready = new Set<(environmentId: string) => void>()
  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => ({
      environmentId: 'env_s',
      name: 'Build Box',
      peerFingerprint: 'fingerprint_s',
      homePeerFingerprint: state.pairing
    }),
    list: async () => [{ environmentId: 'env_s', name: 'Build Box' }],
    hasEnvironment: () => !state.removed,
    onEnvironmentVerified: (listener) => {
      verified.add(listener)
      return () => verified.delete(listener)
    },
    onEnvironmentReady: (listener) => {
      ready.add(listener)
      return () => ready.delete(listener)
    },
    call: async (_selector, method, rawParams, _timeout, _envelope, _revision, send) => {
      if (send?.readyOnly && !state.connected) {
        state.refused += 1
        await state.refusing
        return {
          id: '',
          ok: false,
          error: {
            code: 'runtime_unavailable',
            message: 'Paired server is not currently connected.'
          }
        }
      }
      if (state.offline) {
        state.refused += 1
        throw new Error('Build Box is not answering')
      }
      const pull = method === 'orchestration.peerMailPull' ? PullParams.parse(rawParams) : null
      if (pull) {
        state.pulls.push(pull)
        readyOnlyPulls.push(send?.readyOnly === true)
        // Short waits, so a test sees the loop's next pull.
        pull.waitMs = Math.min(Number(pull.waitMs ?? 0), 100)
      }
      const params = pull ?? rawParams
      if (method === 'status.get') {
        if (state.statusFailures > 0) {
          state.statusFailures -= 1
          throw new Error('Build Box is not answering yet')
        }
        const status = server.runtime.parts.host.getStatus()
        return {
          id: 'status',
          ok: true,
          result: {
            ...status,
            capabilities: [
              ...(status.capabilities ?? []).filter(
                (capability) => capability !== ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY
              ),
              ...(state.capable ? [ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY] : [])
            ],
            hostDescriptor: { installationId: 'install_s' }
          },
          _meta: { runtimeId: server.runtime.parts.host.getRuntimeId() }
        }
      }
      const answered = pull && send?.readyOnly ? state.readyPullAnswered : undefined
      const response = await server.dispatcher.dispatch(
        {
          id: `from_computer_${method}`,
          authToken: 'computer-token',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          authenticatedCallerFingerprint: state.pairing,
          pairedDeviceId: state.deviceId,
          clientKind: 'runtime'
        }
      )
      if (response.ok) {
        answered?.()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      return response as RuntimeRpcResponse<unknown>
    }
  }

  beforeEach(async () => {
    Object.assign(state, freshState())
    readyOnlyPulls.length = 0
    verified.clear()
    ready.clear()
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-asks-'))
    withChat.mockReset()
    withChat.mockImplementation((_botId, _of, work) => work(DOCS_CHAT))
    server = openSide('server', 'Build Box', [makeTestBot({ id: 'ranger', name: 'Ranger' })])
    computer = openSide(
      'computer',
      "Alice's Mac",
      [makeTestBot({ id: 'docs', name: 'Docs' }), makeTestBot({ id: 'notes', name: 'Notes' })],
      transport
    )
    // A pull holds its items while its first read starts the reader thread, for longer than a test waits.
    await orchestrationReader().read(server.db, 'peerWorkerReportPage', { peer: '', limit: 1 })
  })

  afterEach(() => {
    computer.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    server.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    computer.db.close()
    server.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  let callCount = 0
  /** A paired-server-asks call on this computer, from a person in its window unless `asAgent`. */
  async function call(name: string, params: Record<string, unknown>, asAgent = false) {
    callCount += 1
    const response = await new RpcDispatcher({
      runtime: computer.runtime,
      methods: PAIRED_SERVER_ASKS_METHODS
    }).dispatch(
      { id: `${name}_${callCount}`, authToken: 'local', method: name, params },
      asAgent ? {} : { caller: { kind: 'desktop' } }
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }

  async function listening(): Promise<void> {
    computer.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    // The first pull loads its handlers, which can outlast the default second on a busy runner.
    await vi.waitFor(() => expect(listeningClients(server.runtime, 'install_a')).toHaveLength(1), {
      timeout: 10_000
    })
  }

  async function setAccess(allowed: boolean): Promise<void> {
    await call('pairedServerAsks.setServerAccess', { environmentId: 'env_s', allowed })
  }

  async function allowed(): Promise<void> {
    await setAccess(true)
    await listening()
  }

  async function ask(params: Record<string, unknown> = {}) {
    const send = ORCHESTRATION_METHODS.find((entry) => entry.name === 'orchestration.send')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    const context = {
      runtime: server.runtime,
      orchestrationCaller: sessionCaller(ASKER)
    } as RpcContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send handler's receipt for a paired computer carries its message id.
    return (await send.handler(
      {
        from: ASKER,
        onClient: 'install_a',
        to: 'bot:docs',
        subject: 'Where is the install guide?',
        type: 'question',
        ...params
      },
      context
    )) as { message: { id: string } }
  }

  const Cards = z.object({
    cards: z.array(
      z.object({
        kind: z.literal('server_access').optional(),
        messageId: z.string(),
        waitingMessageIds: z.array(z.string()).optional(),
        botId: z.string(),
        serverName: z.string().nullish(),
        rootSession: z.string(),
        from: z.object({ label: z.string(), sender: z.unknown() }),
        subject: z.string(),
        body: z.string()
      })
    )
  })
  const cards = async () => Cards.parse(await call('pairedServerAsks.list', {})).cards

  const awaiting = (id: string) =>
    server.db.db.prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?').get(id)
      ?.awaiting

  const access = () => getPairedServerAccess(computer.db, 'fingerprint_s')?.state ?? null
  const askerMail = () => server.db.inbox.getUnreadMessages(ASKER).map((mail) => mail.body)

  return {
    state,
    readyOnlyPulls,
    verified,
    ready,
    get server() {
      return server
    },
    get computer() {
      return computer
    },
    openSide,
    transport,
    call,
    listening,
    setAccess,
    allowed,
    ask,
    cards,
    awaiting,
    access,
    askerMail
  }
}
