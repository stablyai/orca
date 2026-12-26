import { describe, expect, it } from 'vitest'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { OrcaRuntimeService } from '../orca-runtime'

const WORKSPACE = 'folder:project-work'
describe('desktop session focus publication', () => {
  it('uses only the current renderer publication, including metadata-only chat changes', async () => {
    const runtime = new OrcaRuntimeService()
    expect(runtime.readActiveSessionId(WORKSPACE)).toBeUndefined()
    const seen: (string | null | undefined)[] = []
    const stop = runtime.onActiveSessionChanged(() => {
      seen.push(runtime.readActiveSessionId(WORKSPACE))
    })
    const graph = { tabs: [], leaves: [], rendererGeneration: 'renderer:focus-one' }
    await runtime.syncWindowGraph(1, {
      ...graph,
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A' }
    })
    await runtime.syncWindowGraph(1, {
      ...graph,
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A' }
    })
    await runtime.syncWindowGraph(1, {
      ...graph,
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'claude_B' }
    })
    await runtime.syncWindowGraph(1, {
      ...graph,
      activeSessionIdsByWorkspace: { [WORKSPACE]: null }
    })
    await runtime.syncWindowGraph(1, { ...graph, rendererGeneration: 'renderer:focus-two' })
    expect(seen).toEqual(['codex_A', 'claude_B', null, undefined])
    expect(runtime.readActiveSessionId(WORKSPACE)).toBeUndefined()
    await expect(
      runtime.syncWindowGraph(2, {
        ...graph,
        activeSessionIdsByWorkspace: { [WORKSPACE]: 'wrong_window' }
      })
    ).rejects.toThrow('Runtime graph publisher does not match the authoritative window')
    expect(runtime.readActiveSessionId(WORKSPACE)).toBeUndefined()
    stop()
  })

  it('notifies subscribers when focus becomes unavailable and when a cancelled reload restores it', async () => {
    const runtime = new OrcaRuntimeService()
    const seen: (string | null | undefined)[] = []
    const stop = runtime.onActiveSessionChanged(() => {
      seen.push(runtime.readActiveSessionId(WORKSPACE))
    })
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:before-loss',
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A' }
    })
    const fence = runtime.graphLifecycle.markRendererReloading(1)
    expect(fence).not.toBeNull()
    expect(runtime.graphLifecycle.markRendererReloadCancelled(1, fence!)).toBe(true)
    runtime.graphLifecycle.markGraphReloadFailed(1, 'renderer-process-gone')
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:after-loss',
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'claude_B' }
    })
    runtime.graphLifecycle.markGraphUnavailable(2)
    runtime.graphLifecycle.markGraphUnavailable(1)
    expect(seen).toEqual(['codex_A', undefined, 'codex_A', undefined, 'claude_B', undefined])
    stop()
  })

  it("keeps the main window's chat while a pop-out publishes, takes authority, or main reinstalls", async () => {
    const runtime = new OrcaRuntimeService()
    const main = (generation: string, id: string) =>
      runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: generation,
        activeSessionIdsByWorkspace: { [WORKSPACE]: id }
      })
    const popOut = { tabs: [], leaves: [], rendererGeneration: 'renderer:pop-out' }
    runtime.attachWindow(1)
    await main('renderer:main', 'codex_A')
    runtime.attachWindow(2)
    await runtime.syncWindowGraph(2, popOut)
    expect(runtime.readActiveSessionId(WORKSPACE)).toBe('codex_A')

    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    expect(runtime.readActiveSessionId(WORKSPACE)).toBe('codex_A')

    runtime.graphLifecycle.markGraphReloadFailed(1, 'renderer-process-gone')
    expect(runtime.readActiveSessionId(WORKSPACE)).toBeUndefined()
    await main('renderer:main-recovered', 'claude_B')
    await runtime.syncWindowGraph(2, popOut)
    expect(runtime.readActiveSessionId(WORKSPACE)).toBe('claude_B')

    runtime.graphLifecycle.markGraphUnavailable(2)
    expect(runtime.readActiveSessionId(WORKSPACE)).toBe('claude_B')
  })

  it("notifies subscribers when main's own reinstall makes a reloading main window ready again", async () => {
    const runtime = new OrcaRuntimeService()
    const seen: (string | null | undefined)[] = []
    const folders: (string | undefined)[] = []
    const stop = runtime.onActiveSessionChanged(() => {
      seen.push(runtime.readActiveSessionId(WORKSPACE))
      folders.push(runtime.readActiveSessionFolder(WORKSPACE))
    })
    runtime.attachWindow(1)
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:main',
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A' },
      activeSessionFoldersByWorkspace: { [WORKSPACE]: '/work/a' }
    })
    runtime.attachWindow(2)
    await runtime.syncWindowGraph(2, { tabs: [], leaves: [], rendererGeneration: 'renderer:pop' })
    expect(seen).toEqual(['codex_A'])
    seen.length = 0
    folders.length = 0

    expect(runtime.graphLifecycle.markRendererReloading(1)).not.toBeNull()
    expect(seen).toEqual([undefined])
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })

    expect(seen).toEqual([undefined, 'codex_A'])
    expect(folders).toEqual([undefined, '/work/a'])
    stop()
  })

  it("hides the selected chat when its runtime host contradicts the focused workspace's host", async () => {
    const chatOn = async (host: ExecutionHostId | undefined) => {
      const runtime = new OrcaRuntimeService()
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'renderer:hosts',
        activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A', 'folder:other': null },
        activeSessionFoldersByWorkspace: { [WORKSPACE]: '/work/a' },
        ...(host ? { activeSessionHostsByWorkspace: { [WORKSPACE]: host } } : {})
      })
      return (workspaceHost?: ExecutionHostId) => [
        runtime.readActiveSessionId(WORKSPACE, workspaceHost),
        runtime.readActiveSessionFolder(WORKSPACE, workspaceHost)
      ]
    }
    const shown = ['codex_A', '/work/a']
    const hidden = [undefined, undefined]

    const onEnv1 = await chatOn('runtime:env-1')
    expect(onEnv1('runtime:env-2')).toEqual(hidden)
    expect(onEnv1('local')).toEqual(hidden)
    expect(onEnv1('runtime:env-1')).toEqual(shown)
    // A paired server's chat serves an ssh workspace it reaches: a legitimate pair.
    expect(onEnv1('ssh:box')).toEqual(shown)
    expect(onEnv1(undefined)).toEqual(shown)
    // Equivalent spellings of one environment id are one host.
    expect((await chatOn('runtime:wsl%3Ax'))('runtime:wsl:x')).toEqual(shown)
    expect(onEnv1('runtime:')).toEqual(shown)

    expect((await chatOn('ssh:box'))('runtime:env-1')).toEqual(hidden)
    expect((await chatOn(undefined))('runtime:env-2')).toEqual(shown)

    const runtime = new OrcaRuntimeService()
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:null-chat',
      activeSessionIdsByWorkspace: { [WORKSPACE]: null }
    })
    expect(runtime.readActiveSessionId(WORKSPACE, 'runtime:env-2')).toBeNull()
  })

  it('does not expose headless focus intentions or malformed identities as desktop selection', async () => {
    const runtime = new OrcaRuntimeService()
    await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:pretend',
      activeSessionIdsByWorkspace: { [WORKSPACE]: 'codex_A' }
    })
    expect(runtime.readActiveSessionId(WORKSPACE)).toBeUndefined()
    const desktop = new OrcaRuntimeService()
    await desktop.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer:desktop',
      activeSessionIdsByWorkspace: { [WORKSPACE]: '/provider/file' }
    })
    expect(desktop.readActiveSessionId(WORKSPACE)).toBeUndefined()
  })
})
