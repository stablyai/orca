import { afterEach, expect, it, vi } from 'vitest'

// Fresh module instances, so the shutdown state set here never leaks into other tests.
afterEach(
  () => {
    vi.resetModules()
  },
  // Importing the chat host's runtime module fresh, its whole graph, takes several seconds.
  60_000
)

async function shuttingDownHost() {
  vi.resetModules()
  const { markHostShuttingDown } = await import('../../../startup/quit/host-shutdown-state')
  const runtime = await import('./structured-agent-session-runtime')
  return { markHostShuttingDown, ...runtime }
}

it(
  'never installs the chat host once the host is shutting down, or while it stops (#52673)',
  async () => {
    const {
      markHostShuttingDown,
      ensureStructuredAgentSessionHost,
      stopStructuredAgentSessionRuntime
    } = await shuttingDownHost()
    const install = vi.fn(() => {
      throw new Error('installed during shutdown')
    })
    // Shutdown begins with no host up: a request then must not install one.
    markHostShuttingDown()
    await expect(ensureStructuredAgentSessionHost(install)).rejects.toMatchObject({
      name: 'AbortError'
    })
    // Its teardown stops the chat host while a chat create, its intent still resolving, asks for
    // the host: before, it waited out the stop and installed again.
    void stopStructuredAgentSessionRuntime().catch(() => {})
    await expect(ensureStructuredAgentSessionHost(install)).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(install).not.toHaveBeenCalled()
  },
  // Importing the chat host's runtime module fresh, its whole graph, takes several seconds.
  60_000
)
