import { afterEach, expect, it, vi } from 'vitest'
import { getOpenCodePluginSource } from '../opencode/status-hooks/plugin-source/status-plugin-module-source'
import { getTuiTurnVerdictHoldSource } from './status-plugin-tui-verdict-source'

// The plugins run inside OpenCode; these load their real source the same way.
type VerdictHold = {
  observe(type: string, root: string, error?: { type: string }): void
  holds(level: { root: string; rootFields: Record<string, unknown> }): boolean
}

afterEach(() => {
  vi.useRealTimers()
})

it('two stopped roots awaiting verdicts hold Idle for one window, not one each', () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the source defines exactly this factory.
  const create = new Function(
    `${getTuiTurnVerdictHoldSource().join('\n')}\nreturn createTurnVerdictHold`
  )() as (running: (root: string) => boolean) => VerdictHold
  const hold = create(() => false)
  hold.observe('session.execution.started', 'a')
  hold.observe('session.execution.started', 'b')
  const idle = { root: '', rootFields: {} }
  expect(hold.holds(idle)).toBe(true)
  vi.setSystemTime(1_002_001)
  expect(hold.holds(idle)).toBe(false)
})

type LoadedPlugin = {
  posted: Record<string, unknown>[]
  clearStatusRetry(): void
  postSucceeds(value: boolean): void
  event(sessionID: string, type: string, properties?: Record<string, unknown>): Promise<void>
}

/** The real OpenCode 1 plugin module with a stub hook post, driven through its lifecycle handler. */
function loadPlugin(): LoadedPlugin {
  const source = getOpenCodePluginSource()
    .replace(/^export const /gm, 'const ')
    .replace(/^export default /gm, 'const pluginExport = ')
    .replaceAll('import.meta.url', '"file:///plugin/index.js"')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the module declares these bindings.
  return new Function(
    `${source}
    let postSucceeds = false;
    const posted = [];
    function hookEndpointKey() { return "endpoint"; }
    async function post(name, properties) { posted.push({ name, ...properties }); return postSucceeds; }
    activeFactoryIDs.add(1);
    return {
      posted,
      clearStatusRetry,
      postSucceeds(value) { postSucceeds = value; },
      event(sessionID, type, properties) {
        rootSessionById.set(sessionID, sessionID);
        clearStatusRetry();
        return handleLifecycleEvent({}, { type, properties: { sessionID, ...properties } }, 1);
      },
    };`
  )() as LoadedPlugin
}

const busy = { status: { type: 'busy' } }
const lastPost = (plugin: LoadedPlugin) => {
  const { root_turn_error_id: _id, ...rest } = plugin.posted.at(-1) ?? {}
  return rest
}

it("each root's failure reaches Orca once, even when another root re-prompts first", async () => {
  const plugin = loadPlugin()
  try {
    // A and B both fail while Orca is unreachable.
    await plugin.event('a', 'session.status', busy)
    await plugin.event('b', 'session.status', busy)
    await plugin.event('a', 'session.error', { error: { name: 'provider.quota' } })
    await plugin.event('a', 'session.idle')
    await plugin.event('b', 'session.error', { error: { name: 'provider.rate-limit' } })
    await plugin.event('b', 'session.idle')
    expect(lastPost(plugin)).toMatchObject({ root_turn_error_name: 'provider.rate-limit' })
    // B is re-prompted, which handles B's failure; A's still reaches Orca once it is back.
    await plugin.event('b', 'session.status', busy)
    plugin.postSucceeds(true)
    await plugin.event('b', 'session.idle')
    expect(lastPost(plugin)).toMatchObject({ root_turn_error_name: 'provider.quota' })
    // Orca has A's now, so the next Idle goes out clean.
    await plugin.event('b', 'session.idle')
    await plugin.event('c', 'session.status', busy)
    await plugin.event('c', 'session.idle')
    expect(lastPost(plugin)).toEqual({ name: 'SessionIdle', sessionID: 'c' })
  } finally {
    plugin.clearStatusRetry()
  }
})

it("a failure stays on the pane's Idles until Orca receives it, then never repeats", async () => {
  const plugin = loadPlugin()
  try {
    await plugin.event('a', 'session.status', busy)
    await plugin.event('a', 'session.error', { error: { name: 'provider.quota' } })
    await plugin.event('a', 'session.idle')
    // A child of A keeps the pane busy, then settles: that Idle still carries A's failure, and lands.
    plugin.postSucceeds(true)
    await plugin.event('a', 'session.idle')
    expect(lastPost(plugin)).toMatchObject({ root_turn_error_name: 'provider.quota' })
    await plugin.event('d', 'session.status', busy)
    await plugin.event('d', 'session.idle')
    expect(lastPost(plugin)).toEqual({ name: 'SessionIdle', sessionID: 'd' })
  } finally {
    plugin.clearStatusRetry()
  }
})

it("a root's new turn handles its failure that never reached Orca", async () => {
  const plugin = loadPlugin()
  try {
    await plugin.event('a', 'session.status', busy)
    await plugin.event('a', 'session.error', { error: { name: 'provider.quota' } })
    await plugin.event('a', 'session.idle')
    await plugin.event('a', 'session.status', busy)
    plugin.postSucceeds(true)
    await plugin.event('a', 'session.idle')
    expect(lastPost(plugin)).toEqual({ name: 'SessionIdle', sessionID: 'a' })
  } finally {
    plugin.clearStatusRetry()
  }
})

it('a resumed success cannot publish the previous failed snapshot as its own Idle', async () => {
  const source = getOpenCodePluginSource()
    .replace(/^export const /gm, 'const ')
    .replace(/^export default /gm, 'const pluginExport = ')
    .replaceAll('import.meta.url', '"file:///plugin/index.js"')
  const run = new Function(
    'process',
    `${source}
    const posted = [];
    function hookEndpointKey() { return "endpoint"; }
    async function post(name, properties) { posted.push({ name, ...properties }); return true; }
    return (async () => {
      let listener, running = true;
      const dispose = await setupOpenCode2Tui({
        ui: { router: { current: () => ({ type: "session", sessionID: "s" }) } },
        data: {
          listen(fn) { listener = fn; },
          session: {
            root: id => id,
            status: () => running ? "running" : "idle",
            get: () => ({ outcome: "failed", time: { idle: 100 } })
          }
        }
      });
      try {
        const emit = (type, created) => listener({ details: { type, created, data: { sessionID: "s" } } });
        emit("session.execution.started", 200);
        running = false;
        emit("session.execution.succeeded", 300);
        await lifecycleQueue;
        return posted;
      } finally { await dispose(); }
    })();
  `
  )
  const posts: unknown = await run({ env: { ORCA_PANE_KEY: 'pane' }, argv: [] })
  expect(posts).toEqual([
    { name: 'SessionBusy', sessionID: 's', root_state: 'working' },
    { name: 'SessionIdle', sessionID: 's', root_state: 'done' }
  ])
})
