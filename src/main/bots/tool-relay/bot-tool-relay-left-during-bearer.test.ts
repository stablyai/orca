// Guards #60554: an agent that hangs up while its call through a front waits for that front's tokens
// takes no front slot (its close already fired) and reaches no tool.
import { once } from 'node:events'
import { request, type IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { BotToolRelay } from './bot-tool-relay'
import { FRONT_OPEN_BUDGET, FRONT_STREAM_BUDGET } from './bot-tool-relay-kept-grants'

const FRONT_PORT = 4100
let relay: BotToolRelay | null = null

afterEach(() => {
  relay?.close()
  vi.restoreAllMocks()
})

it.each(['GET', 'POST'])(
  'a %s whose agent left while its front was still being served is neither counted nor forwarded',
  async (method) => {
    const source = vi.fn(async () => ({ kind: 'unavailable' as const }))
    relay = new BotToolRelay(vi.fn(), source)
    const { kept } = relay
    const { origin, token } = await relay.grant('scout', { bot: '/bots/scout' })

    // The connection came through a front whose daemon start hasn't told its kept tokens yet.
    let serve = (): void => {}
    const served = new Promise<void>((resolve) => (serve = resolve))
    vi.spyOn(kept.fronts, 'servedAt').mockImplementation((port) =>
      port === FRONT_PORT ? served : null
    )
    const bearer = kept.bearer.bind(kept)
    const arrived = new Promise<IncomingMessage>((resolve) => {
      vi.spyOn(kept, 'bearer').mockImplementation((req) => {
        kept.cameThroughFront(req.socket, FRONT_PORT)
        resolve(req)
        return bearer(req)
      })
    })

    const agent = request(`${origin}/bot-tools/cred-notion/mcp`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    })
    agent.on('error', () => {})
    agent.end(method === 'POST' ? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' : undefined)
    const req = await arrived
    agent.destroy()
    await once(req.socket, 'close')
    serve()
    await new Promise(setImmediate)

    expect(source).not.toHaveBeenCalled()
    const admitted = Array.from({ length: FRONT_OPEN_BUDGET }, (_, i) => {
      const socket = new Socket()
      kept.cameThroughFront(socket, FRONT_PORT)
      return kept.admitThroughFront(
        { method: i < FRONT_STREAM_BUDGET ? 'GET' : 'POST', socket },
        { shouldKeepAlive: true, once: () => undefined },
        () => ({})
      )
    })
    expect(admitted.filter((call) => call !== null)).toHaveLength(FRONT_OPEN_BUDGET)
  }
)
