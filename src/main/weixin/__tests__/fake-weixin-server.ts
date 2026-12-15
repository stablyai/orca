// Deterministic offline fake of Tencent's Weixin iLink bot API, for tests only (loopback HTTP).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { isWeixinRecord, type WeixinMessage } from '../weixin-api-types'

export type FakeWeixinCall = {
  method: string
  path: string
  headers: Record<string, string>
  body: Record<string, unknown>
  query: Record<string, string>
  /** The call this test failed on purpose; it never reached the service's answer. */
  faulted?: boolean
}

export type FakeWeixinQrStep = Record<string, unknown>

export type FakeWeixinCdnRead = { path: string; param: string }

type CdnObject = { status: number; bytes: Buffer; location?: string }

type UpdateBatch = { messages: WeixinMessage[]; cursor: string }

type Fault = { kind: 'http'; status: number } | { kind: 'json'; ret: number; errmsg?: string }

const LONG_POLL_HOLD_MS = 300

export class FakeWeixinServer {
  private readonly server: Server
  private readonly calls: FakeWeixinCall[] = []
  private readonly qrSteps: FakeWeixinQrStep[] = []
  private readonly batches: UpdateBatch[] = []
  /** The last batch served; replayed until the client confirms it by sending its cursor. */
  private lastServed: UpdateBatch | null = null
  private readonly faults = new Map<string, Fault[]>()
  private updateWaiters: (() => void)[] = []
  private readonly cdnObjects = new Map<string, CdnObject>()
  private readonly cdnReadsValue: FakeWeixinCdnRead[] = []
  private qrGeneration = 0
  private lastCursor = ''
  private baseUrlValue = ''

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        void this.handle(req, res, raw).catch((error: unknown) => {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: String(error) }))
        })
      })
    })
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const address = this.server.address()
        if (typeof address === 'object' && address) {
          this.baseUrlValue = `http://127.0.0.1:${address.port}`
          resolve(this.baseUrlValue)
        } else {
          reject(new Error('fake weixin server did not bind'))
        }
      })
    })
  }

  close(): Promise<void> {
    for (const wake of this.updateWaiters.splice(0)) {
      wake()
    }
    return new Promise((resolve) => this.server.close(() => resolve()))
  }

  recordedCalls(): readonly FakeWeixinCall[] {
    return [...this.calls]
  }

  sentMessages(): { toUserId: string; text: string; contextToken: string; clientId: string }[] {
    return this.calls
      .filter((call) => call.path === '/ilink/bot/sendmessage' && !call.faulted)
      .map((call) => {
        const msg = isWeixinRecord(call.body.msg) ? call.body.msg : {}
        const items = Array.isArray(msg.item_list) ? msg.item_list : []
        const first = isWeixinRecord(items[0]) ? items[0] : {}
        const textItem = isWeixinRecord(first.text_item) ? first.text_item : {}
        return {
          toUserId: String(msg.to_user_id ?? ''),
          text: String(textItem.text ?? ''),
          contextToken: String(msg.context_token ?? ''),
          clientId: String(msg.client_id ?? '')
        }
      })
  }

  cursorsReceived(): string[] {
    return this.calls
      .filter((call) => call.path === '/ilink/bot/getupdates')
      .map((call) => String(call.body.get_updates_buf ?? ''))
  }

  /** Serves bytes for one download parameter; `status` stands in for a refused CDN response, and
   *  `location` for a redirect the client must not follow. */
  queueCdnDownload(
    param: string,
    bytes: Buffer,
    options: { status?: number; location?: string } = {}
  ): void {
    this.cdnObjects.set(param, {
      status: options.status ?? 200,
      bytes,
      ...(options.location ? { location: options.location } : {})
    })
  }

  /** Every CDN download in order, so a test can prove which URL a media item used. */
  cdnReads(): readonly FakeWeixinCdnRead[] {
    return [...this.cdnReadsValue]
  }

  /** Scripted bind-status answers, consumed one poll at a time. */
  queueQrStatus(...steps: FakeWeixinQrStep[]): void {
    this.qrSteps.push(...steps)
  }

  /** One long-poll answer; an empty server holds the request briefly then answers empty. */
  queueUpdates(messages: WeixinMessage[], cursor?: string): void {
    const next = cursor ?? `cursor-${this.batches.length + 1}`
    this.batches.push({ messages, cursor: next })
    for (const wake of this.updateWaiters.splice(0)) {
      wake()
    }
  }

  failNext(method: string, fault: Fault): void {
    const list = this.faults.get(method) ?? []
    list.push(fault)
    this.faults.set(method, list)
  }

  private takeFault(method: string): Fault | undefined {
    return this.faults.get(method)?.shift()
  }

  private record(req: IncomingMessage, raw: string): FakeWeixinCall {
    const url = new URL(req.url ?? '/', this.baseUrlValue || 'http://127.0.0.1')
    let body: Record<string, unknown> = {}
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw)
        body = isWeixinRecord(parsed) ? parsed : {}
      } catch {
        body = {}
      }
    }
    const call: FakeWeixinCall = {
      method: req.method ?? 'GET',
      path: url.pathname,
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([key, value]) => [
          key.toLowerCase(),
          Array.isArray(value) ? value.join(',') : String(value ?? '')
        ])
      ),
      body,
      query: Object.fromEntries(url.searchParams.entries())
    }
    this.calls.push(call)
    return call
  }

  private async handle(req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
    const call = this.record(req, raw)
    const method = methodOf(call.path)
    const fault = this.takeFault(method)
    if (fault) {
      call.faulted = true
    }
    if (fault?.kind === 'http') {
      res.writeHead(fault.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'fake http fault' }))
      return
    }
    if (fault?.kind === 'json') {
      sendJson(res, { ret: fault.ret, errmsg: fault.errmsg ?? 'fake ret fault' })
      return
    }
    switch (call.path) {
      case '/ilink/bot/get_bot_qrcode': {
        this.qrGeneration += 1
        sendJson(res, {
          qrcode: `fake-qrcode-${this.qrGeneration}`,
          qrcode_img_content: `https://liteapp.weixin.qq.com/qrcode/${this.qrGeneration}`
        })
        return
      }
      case '/ilink/bot/get_qrcode_status': {
        const step = this.qrSteps.shift() ?? { status: 'wait' }
        sendJson(res, step)
        return
      }
      case '/ilink/bot/getupdates': {
        const batch = await this.nextBatch(res, String(call.body.get_updates_buf ?? ''))
        this.lastCursor = batch.cursor || this.lastCursor
        sendJson(res, {
          ret: 0,
          msgs: batch.messages,
          get_updates_buf: this.lastCursor,
          longpolling_timeout_ms: 35_000
        })
        return
      }
      case '/ilink/bot/sendmessage': {
        sendJson(res, { ret: 0, errmsg: '' })
        return
      }
      case '/ilink/bot/msg/notifystart':
      case '/ilink/bot/msg/notifystop': {
        sendJson(res, { ret: 0, errmsg: '' })
        return
      }
      case '/c2c/download':
      case '/c2c/full-download': {
        const param = call.query.encrypted_query_param ?? ''
        this.cdnReadsValue.push({ path: call.path, param })
        const object = this.cdnObjects.get(param)
        if (!object) {
          res.writeHead(404, { 'content-type': 'text/plain' })
          res.end('missing')
          return
        }
        res.writeHead(object.status, {
          'content-type': 'application/octet-stream',
          ...(object.location ? { location: object.location } : {})
        })
        res.end(object.bytes)
        return
      }
      default:
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: `unknown path ${call.path}` }))
    }
  }

  private nextBatch(res: ServerResponse, cursor: string): Promise<UpdateBatch> {
    const queued = this.batches.shift()
    if (queued) {
      this.lastServed = queued
      return Promise.resolve(queued)
    }
    if (this.lastServed && cursor !== this.lastServed.cursor) {
      return Promise.resolve(this.lastServed)
    }
    return new Promise<UpdateBatch>((resolve) => {
      const done = (batch: UpdateBatch) => {
        clearTimeout(timer)
        res.off('close', onClose)
        // A closed response must not keep a wake-up that would hand a batch to nobody.
        this.updateWaiters = this.updateWaiters.filter((wake) => wake !== onWake)
        resolve(batch)
      }
      const timer = setTimeout(() => {
        done({ messages: [], cursor: this.lastCursor })
      }, LONG_POLL_HOLD_MS)
      // A client that gives up (its own long-poll timeout) closes the response first.
      const onClose = () => done({ messages: [], cursor: this.lastCursor })
      const onWake = () => {
        const next = this.batches.shift()
        if (next) {
          done(next)
        } else {
          this.updateWaiters.push(onWake)
        }
      }
      res.once('close', onClose)
      this.updateWaiters.push(onWake)
    })
  }
}

function methodOf(path: string): string {
  return path.split('/').pop() ?? path
}

function sendJson(res: ServerResponse, value: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}
