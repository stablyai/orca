import { afterEach, expect, it, vi } from 'vitest'

const REGISTRY = '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

afterEach(() => {
  vi.doUnmock(REGISTRY)
  // Fresh module instances per test, so the shutdown state set here never leaks.
  vi.resetModules()
})

/** The installer as its callers see it: a stop in flight is waited out and the host installed
 *  again afterward, which is what Tidy-up must never trigger once shutdown has begun. */
async function rig() {
  vi.resetModules()
  const host = { id: 'chat-host' }
  let installed: typeof host | null = host
  let stop: { done: () => void; promise: Promise<void> } | null = null
  vi.doMock(REGISTRY, () => ({ getStructuredAgentSessionHost: () => installed }))
  const ensure = vi.fn(async () => {
    await stop?.promise
    installed = host
  })
  const { markHostShuttingDown } = await import('../../startup/quit/host-shutdown-state')
  const { botStructuredHost } = await import('./bot-structured-host')
  const beginStop = () => {
    installed = null
    let done = (): void => {}
    stop = { done: () => done(), promise: new Promise<void>((resolve) => (done = resolve)) }
    return stop
  }
  return {
    host,
    ensure,
    markHostShuttingDown,
    botStructuredHost,
    beginStop,
    runtime: { ensureStructuredAgentSessionHost: ensure }
  }
}

it('gives Tidy-up the running host before shutdown, then never installs it again (#52673)', async () => {
  const { host, ensure, markHostShuttingDown, botStructuredHost, beginStop, runtime } = await rig()
  const tidyUpHost = botStructuredHost(runtime, true)
  await expect(tidyUpHost()).resolves.toBe(host)
  // Shutdown begins and its stop is in flight: the request cancels instead of waiting it out.
  markHostShuttingDown()
  const stop = beginStop()
  await expect(tidyUpHost()).rejects.toMatchObject({ name: 'AbortError' })
  // After the stop completes, still nothing installs.
  stop.done()
  await expect(tidyUpHost()).rejects.toMatchObject({ name: 'AbortError' })
  expect(ensure).toHaveBeenCalledTimes(1)
})

it('leaves every other caller as it was: it still waits out a stop for the host', async () => {
  const { host, ensure, markHostShuttingDown, botStructuredHost, beginStop, runtime } = await rig()
  markHostShuttingDown()
  const stop = beginStop()
  const otherHost = botStructuredHost(runtime)()
  stop.done()
  await expect(otherHost).resolves.toBe(host)
  expect(ensure).toHaveBeenCalledTimes(1)
})

it(
  'never installs for Tidy-up when shutdown begins while the runtime loads the installer (#52673)',
  async () => {
    vi.resetModules()
    const { markHostShuttingDown } = await import('../../startup/quit/host-shutdown-state')
    const { ensureStructuredAgentSessionHost } =
      await import('../../runtime/agent-session/installation/structured-agent-session-runtime')
    const { requireStructuredHostUnlessShuttingDown } = await import('./bot-structured-host')
    const install = vi.fn(() => {
      throw new Error('installed during shutdown')
    })
    let loaded = (): void => {}
    const importing = new Promise<void>((resolve) => (loaded = resolve))
    // As the runtime does: it awaits the installer's dynamic import, then installs.
    const runtime = {
      ensureStructuredAgentSessionHost: async (
        request?: Parameters<typeof ensureStructuredAgentSessionHost>[1]
      ) => {
        await importing
        await ensureStructuredAgentSessionHost(install, request)
      }
    }
    const lookup = requireStructuredHostUnlessShuttingDown(runtime)
    // Shutdown begins after the up-front check passed, while the import is still loading.
    markHostShuttingDown()
    loaded()
    await expect(lookup).rejects.toMatchObject({ name: 'AbortError' })
    expect(install).not.toHaveBeenCalled()
  },
  // Importing the chat host's installer fresh, its whole module graph, takes several seconds.
  60_000
)
