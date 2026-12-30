import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { pluginChatLinkRequestSchema } from '#shared/plugins/contributions/plugin-chat-link-contribution'
import { pluginManifestSchema, type PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import type { PluginPanelPush } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import { pluginRevealRevision } from '../panels/plugin-panel-reveals'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { requestPluginChatLink, type PluginChatLinkRequestDeps } from './plugin-chat-link-request'

const KEY = 'samples.board'

function manifest(title = 'Tasks'): PluginManifest {
  return pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'board',
    publisher: 'samples',
    name: 'Board',
    version: '1.0.0',
    engines: { orca: '>=1.4.328' },
    pluginApi: 1,
    execution: 'trusted-worker',
    main: 'worker.js',
    capabilities: [],
    contributes: {
      panels: [{ id: 'tasks', title, entry: 'panel.html' }],
      chatLinks: [{ id: 'task', pattern: 'TASK-\\d{1,4}' }]
    }
  })
}

function plugin(m: PluginManifest = manifest()): ValidDiscoveredPlugin {
  return {
    pluginKey: KEY,
    rootDir: `/plugins/${KEY}`,
    manifest: m,
    consentFingerprint: 'fingerprint',
    contentHash: 'hash',
    isDev: false
  }
}

function worker(answer: unknown): PluginWorkerHandle {
  return {
    commands: [],
    invokeCommand: vi.fn(),
    deliverEvent: vi.fn(),
    requestFromPanel: vi.fn(),
    requestChatLink: vi.fn(async () => answer),
    runHook: vi.fn(),
    notifyDataChanged: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: vi.fn(async () => {}),
    kill: vi.fn(),
    onExit: vi.fn()
  }
}

type Reveal = PluginChatLinkRequestDeps['reveal']

function deps(answer: unknown): PluginChatLinkRequestDeps & { reveal: Mock<Reveal> } {
  return {
    findApprovedPlugin: () => plugin(),
    ensureWorker: async () => worker(answer),
    grantedCapabilities: () => [],
    reveal: vi.fn<Reveal>(async () => null),
    log: () => () => {}
  }
}

const OPEN = { link: 'task', kind: 'open', text: 'TASK-12' }

describe('requestPluginChatLink', () => {
  it('hands the reveal to the panel side and answers the chat without it', async () => {
    const d = deps({ kind: 'panel', panel: 'tasks', reveal: { task: 12 } })
    const answer = await requestPluginChatLink(d, KEY, OPEN)
    expect(answer).toEqual({ kind: 'open', action: { kind: 'panel', panel: 'tasks' } })
    expect(d.reveal).toHaveBeenCalledWith(
      { pluginKey: KEY, panelId: 'tasks', revision: pluginRevealRevision(plugin()) },
      { task: 12 }
    )
  })

  it('gives the worker the workspace id only with the workspace:read grant', async () => {
    // The worker answers with the id it was given.
    const echo: PluginWorkerHandle = {
      ...worker(null),
      requestChatLink: async (params) => [
        pluginChatLinkRequestSchema.parse(params).workspaceId ?? 'none'
      ]
    }
    for (const [granted, seen] of [
      [['workspace:read'], 'ws'],
      [[], 'none'],
      [null, 'none']
    ] as const) {
      const d = {
        ...deps(null),
        ensureWorker: async () => echo,
        grantedCapabilities: () => granted
      }
      const request = { link: 'task', kind: 'resolve', texts: ['TASK-12'], workspaceId: 'ws' }
      expect(await requestPluginChatLink(d, KEY, request)).toEqual({
        kind: 'resolve',
        known: [seen]
      })
    }
  })

  it('refuses an answer over the panel post size before parsing it', async () => {
    const d = deps({ kind: 'panel', panel: 'tasks', reveal: 'x'.repeat(300 * 1024) })
    await expect(requestPluginChatLink(d, KEY, OPEN)).rejects.toMatchObject({ code: 'too_large' })
    expect(d.reveal).not.toHaveBeenCalled()
  })
})

describe('chat link reveals in the panel bridge', () => {
  let current: ValidDiscoveredPlugin
  let bridge: PluginPanelBridge

  beforeEach(() => {
    vi.useFakeTimers()
    current = plugin()
    bridge = new PluginPanelBridge({
      findApprovedPlugin: () => current,
      grantedCapabilities: () => [],
      ensureWorker: async () => worker(null),
      runningWorker: () => null,
      log: () => () => {}
    })
  })

  afterEach(() => {
    bridge.dispose()
    vi.useRealTimers()
  })

  function openPanel(id: string, ownerKey: string): PluginPanelPush[] {
    const pushes: PluginPanelPush[] = []
    bridge.open(
      { id, surface: 'panel', contributionId: 'tasks' },
      KEY,
      (push) => pushes.push(push),
      ownerKey
    )
    return pushes
  }

  const target = (ownerKey: string, revision = pluginRevealRevision(plugin())) => ({
    ownerKey,
    pluginKey: KEY,
    panelId: 'tasks',
    revision
  })

  it('reaches only the panel in the window whose chat asked', () => {
    const asking = openPanel('p1', 'renderer:1')
    const other = openPanel('p2', 'renderer:2')
    bridge.reveal(target('renderer:1'), { task: 12 })
    expect(asking).toContainEqual({ kind: 'reveal', payload: { task: 12 } })
    expect(other.filter((push) => push.kind === 'reveal')).toEqual([])
  })

  it('holds a reveal for the asking window only, and not past a plugin change', () => {
    bridge.reveal(target('renderer:1'), { task: 12 })
    const elsewhere = openPanel('p2', 'renderer:2')
    vi.advanceTimersByTime(2_000)
    expect(elsewhere.filter((push) => push.kind === 'reveal')).toEqual([])

    const asking = openPanel('p1', 'renderer:1')
    vi.advanceTimersByTime(2_000)
    expect(asking).toContainEqual({ kind: 'reveal', payload: { task: 12 } })

    bridge.reveal(target('renderer:3'), { task: 14 })
    current = plugin(manifest('Tasks v2'))
    const reloaded = openPanel('p3', 'renderer:3')
    vi.advanceTimersByTime(2_000)
    expect(reloaded.filter((push) => push.kind === 'reveal')).toEqual([])
  })

  it('drops a reveal past the post size budget', () => {
    const pushes = openPanel('p1', 'renderer:1')
    bridge.reveal(target('renderer:1'), 'x'.repeat(300 * 1024))
    expect(pushes.filter((push) => push.kind === 'reveal')).toEqual([])
  })

  it('leaves nothing for the next document when the window reloads before the answer', async () => {
    const window = new AbortController()
    const answering = {
      ...deps(null),
      ensureWorker: async () => {
        window.abort()
        bridge.dropReveals('renderer:1')
        return worker({ kind: 'panel', panel: 'tasks', reveal: { task: 12 } })
      },
      reveal: async (asked: Parameters<Reveal>[0], payload: unknown) =>
        bridge.reveal({ ...asked, ownerKey: 'renderer:1' }, payload)
    }
    await expect(requestPluginChatLink(answering, KEY, OPEN, window.signal)).rejects.toMatchObject({
      code: 'cancelled'
    })
    expect(openPanel('p1', 'renderer:1')).toEqual([])
  })

  it('fails the click when the plugin changes while its worker answers', async () => {
    const answering = {
      ...deps(null),
      ensureWorker: async () => {
        current = plugin(manifest('Tasks v2'))
        return worker({ kind: 'panel', panel: 'tasks', reveal: { task: 12 } })
      },
      reveal: async (asked: Parameters<Reveal>[0], payload: unknown) =>
        bridge.reveal({ ...asked, ownerKey: 'renderer:1' }, payload)
    }
    await expect(requestPluginChatLink(answering, KEY, OPEN)).rejects.toMatchObject({
      code: 'cancelled'
    })
  })

  it('forgets a held reveal when its window reloads', () => {
    bridge.reveal(target('renderer:1'), { task: 12 })
    bridge.dropReveals('renderer:1')
    expect(openPanel('p1', 'renderer:1')).toEqual([])
  })
})
