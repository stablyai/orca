// Runs the real Worker in workerd against stand-ins for Apple, Google and the gateway.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  deriveEdgeLinkKeys,
  mintEdgeSessionToken
} from '@orca-cloud/push-contract/edge-session-token'
import type { EdgeDevice } from '@orca-cloud/push-contract/edge-link-messages'

const SECRET = 'local-test-secret-local-test-secret'
const APP = fileURLToPath(new URL('..', import.meta.url).href)

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export async function until(
  condition: () => boolean | Promise<boolean>,
  ms = 20_000
): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error('timed out waiting')
    }
    await sleep(50)
  }
}

export type Answer = { status: number; body: string }

// A new connection each time: Node's fetch can throw outside any promise when a killed server's
// socket is reused.
export async function call(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<Answer> {
  return await new Promise((resolve, reject) => {
    const request = httpRequest(
      url,
      { method: init.method ?? 'GET', headers: init.headers ?? {}, agent: false, timeout: 15_000 },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() })
        )
      }
    )
    request.on('timeout', () => request.destroy(new Error('timeout')))
    request.on('error', reject)
    request.end(init.body)
  })
}

async function listen(
  handler: (request: IncomingMessage, body: string, response: ServerResponse) => void
): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => handler(request, Buffer.concat(chunks).toString(), response))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

// Below the range the system hands out: it gives those to any connection, and nothing can listen on
// such a port until a minute after the connection ends.
async function freePort(): Promise<number> {
  for (let tries = 1; ; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 12_768)
    const server = createServer()
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      server.once('error', resolve)
      server.listen(port, '127.0.0.1', () => resolve(null))
    })
    if (!error) {
      await new Promise((resolve) => server.close(resolve))
      return port
    }
    if (error.code !== 'EADDRINUSE' || tries === 20) {
      throw error
    }
  }
}

const hasEnded = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null

export type Delivery = {
  phone: string
  seq: number
  at: number
  kind: string
  endedAt: number
  // All that the provider was sent.
  sent: string
  collapseId: string
}
type Reply = { status: number; body?: string; ms?: number }

export class EdgeHarness {
  readonly deliveries: Delivery[] = []
  // Overlapping sends to one phone, which must never happen while a shard is up.
  overlaps = 0
  tokensServed = 0
  googleDown = false
  providerMs = 5
  reply: (phone: string, seq: number, authorization: string) => Reply = () => ({ status: 200 })
  covered = false
  readonly reports: Record<string, number>[] = []
  refusesReports = false
  private readonly open = new Map<string, number>()
  private readonly data = mkdtempSync(join(tmpdir(), 'push-edge-'))
  private readonly servers: Server[] = []
  private vars: Record<string, string> = {}
  private worker: ChildProcess | null = null
  private port = 0
  get origin(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(vars: Record<string, string> = {}): Promise<this> {
    this.port = await freePort()
    const provider = await listen((request, body, response) => {
      const message = JSON.parse(body) as {
        orca?: { notificationSeq: number; kind?: string }
        message?: { token: string; data: Record<string, string> }
      }
      const phone = message.message?.token ?? request.url!.split('/').at(-1)!
      const seq = Number(message.orca?.notificationSeq ?? message.message?.data.notificationSeq)
      const at = Date.now()
      this.overlaps += this.open.get(phone) ? 1 : 0
      this.open.set(phone, (this.open.get(phone) ?? 0) + 1)
      const reply = this.reply(phone, seq, String(request.headers.authorization))
      setTimeout(() => {
        this.open.set(phone, this.open.get(phone)! - 1)
        if (reply.status === 200) {
          this.deliveries.push({
            phone,
            seq,
            at,
            kind: message.orca?.kind ?? 'alert',
            endedAt: Date.now(),
            sent: body,
            collapseId: String(request.headers['apns-collapse-id'])
          })
        }
        response.writeHead(reply.status).end(reply.body ?? '{}')
      }, reply.ms ?? this.providerMs)
    })
    const { internalBearer } = await deriveEdgeLinkKeys(SECRET)
    const gateway = await listen((request, body, response) => {
      if (request.headers.authorization !== `Bearer ${internalBearer}`) {
        response.writeHead(404).end()
      } else if (request.url === '/internal/provider-tokens') {
        const token = `token-${++this.tokensServed}`
        response.end(
          JSON.stringify({
            apns: { token, issuedAt: Date.now() },
            fcm: this.googleDown ? null : { token, expiresAt: Date.now() + 3_600_000 }
          })
        )
      } else if (request.url === '/internal/counters') {
        this.reports.push(JSON.parse(body) as Record<string, number>)
        response.writeHead(this.refusesReports ? 503 : 200).end('{}')
      } else {
        response.end(JSON.stringify({ covered: this.covered }))
      }
    })
    this.servers.push(provider.server, gateway.server)
    this.vars = {
      EDGE_LINK_SECRET: SECRET,
      APNS_ORIGIN: provider.origin,
      FCM_ORIGIN: provider.origin,
      GATEWAY_ORIGIN: gateway.origin,
      ...vars
    }
    // The caller never gets a harness that failed to start, so it cannot stop it.
    await this.run().catch(async (error) => {
      await this.stop()
      throw error
    })
    return this
  }

  async run(vars: Record<string, string> = {}): Promise<void> {
    Object.assign(this.vars, vars)
    const flags = Object.entries(this.vars).flatMap(([name, value]) => [
      '--var',
      `${name}:${value}`
    ])
    const worker = spawn(
      join(APP, 'node_modules/.bin/wrangler'),
      [
        'dev',
        '--port',
        String(this.port),
        '--ip',
        '127.0.0.1',
        '--inspector-port',
        '0',
        '--persist-to',
        this.data,
        '--show-interactive-dev-session=false',
        ...flags
      ],
      {
        cwd: APP,
        detached: true,
        stdio: process.env.EDGE_TEST_LOGS ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }
      }
    )
    this.worker = worker
    let output = ''
    for (const stream of [worker.stdout, worker.stderr]) {
      stream?.on('data', (chunk) => (output += chunk))
    }
    const healthy = async () => {
      if (hasEnded(worker)) {
        throw new Error(`ended with ${worker.signalCode ?? `code ${worker.exitCode}`}`)
      }
      return (await call(`${this.origin}/health`).catch(() => null))?.status === 200
    }
    await until(healthy, 60_000).catch((error: Error) => {
      throw new Error(`wrangler dev did not start: ${error.message}\n${output}`)
    })
  }

  // SIGKILL for the whole group: no shutdown code runs, as when a machine is lost.
  async kill(): Promise<void> {
    const { worker } = this
    this.worker = null
    if (worker?.pid && !hasEnded(worker)) {
      const exited = new Promise((resolve) => worker.once('exit', resolve))
      process.kill(-worker.pid, 'SIGKILL')
      await exited
      await until(async () => (await call(`${this.origin}/health`).catch(() => null)) === null)
    }
  }

  // Every byte the Worker has on disk, write-ahead logs included.
  stored(): string {
    return readdirSync(this.data, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
      .join('\n')
  }

  async stop(): Promise<void> {
    await this.kill()
    for (const server of this.servers) {
      server.closeAllConnections()
      server.close()
    }
    rmSync(this.data, { recursive: true, force: true })
  }

  async internal(path: string, body: unknown): Promise<Answer> {
    const { internalBearer } = await deriveEdgeLinkKeys(SECRET)
    return await call(`${this.origin}/internal/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  }

  async host(phones: string[], platform: 'ios' | 'android' = 'ios'): Promise<EdgeHost> {
    const hostFingerprint = randomBytes(12).toString('base64url')
    const devices = phones.map((phone): EdgeDevice => ({
      registrationId: phone,
      platform,
      token: phone,
      ...(platform === 'ios' && { apnsEnvironment: 'production' as const }),
      dead: false,
      version: 1
    }))
    const response = await this.internal('hosts/offer', {
      hostFingerprint,
      devices,
      readAt: Date.now()
    })
    const { accepted } = JSON.parse(response.body) as { accepted: boolean }
    const { session } = await deriveEdgeLinkKeys(SECRET)
    const token = await mintEdgeSessionToken(session, hostFingerprint, Date.now() + 3_600_000)
    return new EdgeHost(this.origin, hostFingerprint, token, accepted)
  }
}

class EdgeHost {
  constructor(
    private readonly origin: string,
    readonly fingerprint: string,
    readonly token: string,
    readonly accepted: boolean
  ) {}

  async post(
    registrationIds: string[],
    seq: number,
    more: Record<string, unknown> = {},
    receipts?: string
  ): Promise<Answer> {
    return await call(`${this.origin}/v1/send`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
        ...(receipts && { 'x-orca-push-receipts': receipts })
      },
      body: JSON.stringify({
        v: 1,
        registrationIds,
        notification: {
          notificationId: `id-${seq}`,
          notificationSeq: seq,
          notificationEpoch: 'epoch',
          source: 'agent-task-complete',
          agentState: 'finished',
          title: 'Done',
          body: 'ok',
          ...more
        }
      })
    })
  }

  async send(
    registrationIds: string[],
    seq: number,
    more: Record<string, unknown> = {},
    receipts?: string
  ): Promise<{ registrationId: string; status: string; receiptId?: string }[]> {
    const response = await this.post(registrationIds, seq, more, receipts)
    if (response.status !== 200) {
      throw new Error(`status ${response.status}`)
    }
    return (
      JSON.parse(response.body) as {
        results: { registrationId: string; status: string; receiptId?: string }[]
      }
    ).results
  }
}
