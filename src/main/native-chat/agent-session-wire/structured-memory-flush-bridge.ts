import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { z } from 'zod'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { StructuredMemoryFlushPlan } from './structured-agent-session-memory-flush'

const requestSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('ready') }),
    z.strictObject({ operation: z.literal('begin') }),
    z.strictObject({
      operation: z.literal('tool'),
      runId: z.uuid(),
      name: z.string(),
      input: z.unknown()
    }),
    z.strictObject({ operation: z.literal('finish'), runId: z.uuid() }),
    z.strictObject({ operation: z.literal('abort'), runId: z.uuid() })
  ])
)
type FlushRun = {
  id: string
  abort: AbortController
  signal: AbortSignal
  plan: StructuredMemoryFlushPlan
}

/** A provider-local rendezvous: the host, never the request, selects the source authority. */
export class StructuredMemoryFlushBridge {
  private readonly token = randomBytes(32).toString('hex')
  private readonly server: Server
  private readonly queues = new Map<string, Promise<void>>()
  private active?: FlushRun
  private preparing?: AbortController
  private closed = false
  private closing?: Promise<void>
  private endpoint = ''
  private readonly readiness = Promise.withResolvers<void>()

  private constructor(
    private readonly prepare: (signal: AbortSignal) => Promise<StructuredMemoryFlushPlan | null>,
    private readonly assertCurrent: () => void
  ) {
    void this.readiness.promise.catch(() => {})
    this.server = createServer((request, response) => {
      if (!this.authorized(request)) {
        response.writeHead(403).end()
        request.resume()
        return
      }
      void readRequestBody(request)
        .then((body) =>
          runKeyedSerializedOperation(this.queues, 'provider', () => this.handle(body))
        )
        .then(
          (result) => {
            response.writeHead(200, {
              'content-type': 'application/json',
              'cache-control': 'no-store'
            })
            response.end(JSON.stringify(result))
          },
          () => {
            response.writeHead(409, {
              'content-type': 'application/json',
              'cache-control': 'no-store'
            })
            response.end(JSON.stringify({ error: 'Knowledge preservation did not complete.' }))
          }
        )
    })
    this.server.requestTimeout = 10_000
    this.server.headersTimeout = 10_000
  }

  static async open(
    prepare: (signal: AbortSignal) => Promise<StructuredMemoryFlushPlan | null>,
    assertCurrent: () => void
  ): Promise<StructuredMemoryFlushBridge> {
    const bridge = new StructuredMemoryFlushBridge(prepare, assertCurrent)
    await new Promise<void>((resolve, reject) => {
      bridge.server.once('error', reject)
      bridge.server.listen(0, '127.0.0.1', () => {
        bridge.server.off('error', reject)
        resolve()
      })
    })
    const address = bridge.server.address()
    if (!address || typeof address === 'string') {
      await bridge.close()
      throw new Error('Memory preservation bridge has no local address')
    }
    bridge.endpoint = `http://127.0.0.1:${address.port}/flush`
    bridge.server.unref()
    return bridge
  }

  get running(): boolean {
    return (
      this.preparing !== undefined || (this.active !== undefined && !this.active.signal.aborted)
    )
  }

  get configuration(): string {
    return JSON.stringify({ endpoint: this.endpoint, token: this.token })
  }

  waitUntilReady(signal: AbortSignal): Promise<void> {
    return waitForPromiseWithSignal(
      this.readiness.promise,
      AbortSignal.any([signal, AbortSignal.timeout(5000)])
    )
  }

  cancel(): void {
    this.preparing?.abort()
    this.active?.abort.abort()
    this.active = undefined
  }

  close(): Promise<void> {
    this.closing ??= this.closeServer()
    return this.closing
  }

  private async closeServer(): Promise<void> {
    this.closed = true
    this.readiness.reject(new Error('Memory preservation bridge closed'))
    this.cancel()
    const closed = new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve()))
    )
    this.server.closeAllConnections()
    await closed
  }

  private authorized(request: IncomingMessage): boolean {
    const authorization = request.headers.authorization
    if (
      this.closed ||
      request.method !== 'POST' ||
      request.url !== '/flush' ||
      request.headers.origin !== undefined ||
      typeof authorization !== 'string'
    ) {
      return false
    }
    const actual = Buffer.from(authorization)
    const expected = Buffer.from(`Bearer ${this.token}`)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }

  private async handle(body: unknown): Promise<unknown> {
    if (this.closed) {
      throw new Error('Memory preservation bridge closed')
    }
    this.assertCurrent()
    const request = requestSchema.parse(body)
    if (request.operation === 'ready') {
      this.readiness.resolve()
      return { ok: true }
    }
    if (request.operation === 'begin') {
      if (this.active && !this.active.signal.aborted) {
        throw new Error('Memory preservation is already running')
      }
      const abort = new AbortController()
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)])
      this.preparing = abort
      try {
        const plan = await waitForPromiseWithSignal(this.prepare(signal), signal)
        signal.throwIfAborted()
        this.assertCurrent()
        if (!plan) {
          return { skipped: true }
        }
        await plan.revalidate()
        signal.throwIfAborted()
        const run = { id: randomUUID(), abort, signal, plan }
        this.active = run
        return {
          runId: run.id,
          prompt: plan.prompt,
          tools: plan.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: z.toJSONSchema(z.object(tool.schema), { target: 'draft-7' })
          }))
        }
      } finally {
        if (this.preparing === abort) {
          this.preparing = undefined
        }
      }
    }
    const run = this.active
    if (!run || run.id !== request.runId) {
      throw new Error('Memory preservation run changed')
    }
    if (request.operation === 'abort') {
      this.cancel()
      return { ok: true }
    }
    const verify = async () => {
      run.signal.throwIfAborted()
      this.assertCurrent()
      if (this.active !== run) {
        throw new Error('Memory preservation run changed')
      }
      await run.plan.revalidate()
      run.signal.throwIfAborted()
    }
    await verify()
    if (request.operation === 'finish') {
      this.active = undefined
      return { ok: true }
    }
    const tool = run.plan.tools.find((entry) => entry.name === request.name)
    if (!tool) {
      throw new Error('Memory preservation tool is not allowed')
    }
    const result = await tool.invoke(request.input)
    await verify()
    return { result }
  }
}
