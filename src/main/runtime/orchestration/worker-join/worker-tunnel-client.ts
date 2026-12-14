import { connect } from 'node:net'
import { hostname } from 'node:os'
import WebSocket, { type RawData } from 'ws'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { WorkerJoinLink } from '../../../../shared/orchestration/worker-join/worker-join-link'
import { WORKER_JOIN_ERROR_CODES as CODES } from '../../../../shared/orchestration/worker-join/worker-join-methods'
import { TunnelMux, type TunnelStream } from './worker-tunnel-mux'
import {
  openReply,
  readChallenge,
  sealHello,
  WORKER_TUNNEL_PATH,
  type ReplyPayloadValue
} from './worker-tunnel-handshake'
import { workerMachineKey } from './worker-machine-key'
import { isPoolManager, podJoinToken } from './pool-manager/pool-manager-role'
import type { WorkerJoinHost } from './worker-join-host'
import {
  clearWorkerJoinedState,
  writeWorkerJoinedState,
  type WorkerJoinedState
} from './worker-join-state'

const MIN_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000
const MAX_TUNNEL_FRAME_BYTES = 2 * 1024 * 1024
/** Refusals a retry cannot fix: the owner must act (new link, or the worker was removed). */
const FINAL_JOIN_REFUSALS: ReadonlySet<string> = new Set([
  CODES.linkInvalid,
  CODES.linkExpired,
  CODES.linkRevoked,
  CODES.linkUsed,
  CODES.poolUnknown,
  CODES.installationRetired
])

export type WorkerTunnelTarget =
  | { mode: 'join'; link: WorkerJoinLink }
  | { mode: 'resume'; state: WorkerJoinedState }

export type WorkerTunnelDeps = {
  host: WorkerJoinHost
  installationId: () => Promise<string>
  instanceName?: string
  log?: (message: string) => void
  /** Joins again when the coordinator forgot it (a new pod on a pruned member's volume). */
  rejoinLink?: () => Promise<WorkerJoinLink | null>
}

/** Keeps this worker's one tunnel to its coordinator open: join once, then resume on every reconnect. */
export class WorkerTunnelClient {
  private ws: WebSocket | null = null
  private timer: NodeJS.Timeout | null = null
  private failures = 0
  private stopped = false
  private addressIndex = 0
  private coordinatorDeviceId: string | null = null
  private highestEpoch: number | undefined
  private epochWrite: Promise<void> = Promise.resolve()

  constructor(
    private target: WorkerTunnelTarget,
    private readonly deps: WorkerTunnelDeps
  ) {
    this.highestEpoch = target.mode === 'resume' ? target.state.coordinatorEpoch : undefined
  }

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.ws?.terminate()
  }

  private log(message: string): void {
    ;(this.deps.log ?? console.warn)(`[worker-join] ${message}`)
  }

  private coordinator(): WorkerJoinLink['coordinator'] {
    return this.target.mode === 'join'
      ? this.target.link.coordinator
      : this.target.state.coordinator
  }

  private connect(): void {
    if (this.stopped) {
      return
    }
    const { addresses, port } = this.coordinator()
    const address = addresses[this.addressIndex++ % addresses.length]!
    const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address
    const ws = new WebSocket(`ws://${host}:${port}${WORKER_TUNNEL_PATH}`, {
      maxPayload: MAX_TUNNEL_FRAME_BYTES,
      handshakeTimeout: 10_000
    })
    this.ws = ws
    let mux: TunnelMux | null = null
    let helloKey: Uint8Array | null = null
    let challenge: string | null = null
    ws.on('message', (data: RawData, isBinary: boolean) => {
      const bytes = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data)
      if (isBinary) {
        mux?.receive(bytes)
        return
      }
      const text = bytes.toString('utf-8')
      if (challenge === null) {
        challenge = readChallenge(text)
        if (challenge === null) {
          ws.terminate()
          return
        }
        void this.sendHello(ws, challenge).then(
          (key) => {
            helloKey = key
          },
          () => ws.terminate()
        )
        return
      }
      if (!helloKey) {
        return
      }
      const reply = openReply(this.coordinator().publicKeyB64, helloKey, challenge, text)
      if (reply && reply.t !== 'refused' && !this.acceptsTerm(reply.epoch)) {
        ws.terminate()
        return
      }
      if (reply?.t === 'accepted') {
        // Joins pair through the tunnel before the welcome; streams only once the pinned key answered.
        mux ??= new TunnelMux(
          (frame, done) => ws.send(frame, { binary: true }, done),
          (stream) => this.serveStream(stream)
        )
        return
      }
      void this.onReply(ws, reply)
    })
    ws.on('close', () => {
      mux?.close()
      this.scheduleReconnect()
    })
    ws.on('error', () => ws.terminate())
  }

  /** False for a coordinator of a lower term than one seen (a fenced HA ex-leader); no term
   *  (plain mode) is always accepted. */
  private acceptsTerm(epoch: number | undefined): boolean {
    if (epoch === undefined) {
      return true
    }
    if (this.highestEpoch !== undefined && epoch < this.highestEpoch) {
      this.log(`Refusing coordinator term ${epoch}: term ${this.highestEpoch} already served here.`)
      return false
    }
    if (epoch !== this.highestEpoch) {
      this.highestEpoch = epoch
      if (this.target.mode === 'resume') {
        const state = { ...this.target.state, coordinatorEpoch: epoch }
        this.target = { mode: 'resume', state }
        this.epochWrite = writeWorkerJoinedState(this.deps.host.userDataPath, state).catch(() =>
          this.log('Could not record the coordinator term.')
        )
      }
    }
    return true
  }

  private async sendHello(ws: WebSocket, challenge: string): Promise<Uint8Array> {
    const { publicKeyB64 } = this.coordinator()
    if (this.target.mode === 'resume') {
      const { environmentId, credential } = this.target.state
      const hello = sealHello(publicKeyB64, challenge, {
        mode: 'resume',
        environmentId,
        credential
      })
      ws.send(hello.message)
      return hello.secretKey
    }
    const pairingCode = this.deps.host.createCoordinatorPairingCode()
    if (!pairingCode) {
      throw new Error('This Orca cannot create a pairing offer for its coordinator')
    }
    this.coordinatorDeviceId = parsePairingCode(pairingCode)?.pairedDeviceId ?? null
    const installationId = await this.deps.installationId()
    const podToken = await podJoinToken()
    const name = (this.deps.instanceName ?? process.env.ORCA_INSTANCE_ID ?? hostname()).slice(
      0,
      128
    )
    const hello = sealHello(publicKeyB64, challenge, {
      mode: 'join',
      tokenId: this.target.link.tokenId,
      secret: this.target.link.secret,
      pairingCode,
      facts: {
        name,
        installationId,
        machineKey: workerMachineKey(publicKeyB64, installationId),
        ...(isPoolManager() ? { role: 'pool-manager' as const } : {}),
        ...(podToken ? { podToken } : {})
      }
    })
    ws.send(hello.message)
    return hello.secretKey
  }

  private async onReply(
    ws: WebSocket,
    reply: Exclude<ReplyPayloadValue, { t: 'accepted' }> | null
  ): Promise<void> {
    if (!reply) {
      // Not sealed by the pinned coordinator: never trusted, never final.
      ws.terminate()
      return
    }
    if (reply.t === 'welcome') {
      this.failures = 0
      if (this.target.mode === 'join' && reply.credential) {
        const state: WorkerJoinedState = {
          v: 1,
          coordinator: this.target.link.coordinator,
          environmentId: reply.environmentId,
          credential: reply.credential,
          joinedAt: new Date().toISOString(),
          ...(this.coordinatorDeviceId ? { coordinatorDeviceId: this.coordinatorDeviceId } : {}),
          ...(this.highestEpoch !== undefined ? { coordinatorEpoch: this.highestEpoch } : {})
        }
        await writeWorkerJoinedState(this.deps.host.userDataPath, state)
        this.target = { mode: 'resume', state }
        this.log('Joined the coordinator as a worker.')
      }
      // Pinned to one coordinator: whatever else was paired here (also while it was down) loses
      // access on the first welcome and on every resume.
      const coordinatorDeviceId =
        this.target.mode === 'resume' ? this.target.state.coordinatorDeviceId : undefined
      if (coordinatorDeviceId) {
        this.deps.host.keepOnlyDevice(coordinatorDeviceId)
      }
      return
    }
    // A resume is final only when the coordinator no longer knows this worker (removed); a refusal
    // from a coordinator hiccup (join_failed) is retried, never a reason to forget it.
    const final =
      this.target.mode === 'resume'
        ? reply.code === CODES.linkInvalid
        : FINAL_JOIN_REFUSALS.has(reply.code)
    if (final) {
      if (this.target.mode === 'resume') {
        // The coordinator removed this worker; it is an ordinary server again, or joins anew.
        await this.epochWrite
        await clearWorkerJoinedState(this.deps.host.userDataPath)
        const link = (await this.deps.rejoinLink?.()) ?? null
        if (link) {
          this.target = { mode: 'join', link }
          this.log(`The coordinator no longer knows this worker (${reply.code}); joining again.`)
          ws.close()
          return
        }
      }
      this.stopped = true
      this.log(`The coordinator refused this worker (${reply.code}); not retrying.`)
    } else {
      this.log(`The coordinator refused this worker for now (${reply.code}); retrying.`)
    }
    ws.close()
  }

  private serveStream(stream: TunnelStream): void {
    const bound = this.deps.host.boundEndpoint()
    if (!bound) {
      stream.destroy()
      return
    }
    const local = connect(Number(new URL(bound).port), '127.0.0.1')
    stream.pipe(local).pipe(stream)
    const close = (): void => {
      stream.destroy()
      local.destroy()
    }
    local.on('error', close)
    stream.on('error', close)
    local.on('close', close)
    stream.on('close', close)
  }

  private scheduleReconnect(): void {
    this.ws = null
    if (this.stopped) {
      return
    }
    this.failures += 1
    const ceiling = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** Math.min(this.failures, 6))
    this.timer = setTimeout(() => this.connect(), ceiling / 2 + Math.random() * (ceiling / 2))
  }
}
