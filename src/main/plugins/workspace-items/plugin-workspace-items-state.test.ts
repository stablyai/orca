import { describe, expect, it } from 'vitest'
import { PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT } from '../../../shared/plugins/contributions/plugin-workspace-item-contribution'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import {
  PluginWorkspaceItemsState,
  pluginWorkspaceItemsRevision
} from './plugin-workspace-items-state'

const sampleItem = (id = 'doc-1') => ({
  id,
  text: 'Linked doc',
  command: 'docs.open'
})

describe('PluginWorkspaceItemsState', () => {
  it('replaces per workspace immutably, emits patches, and clears empty arrays', () => {
    const state = new PluginWorkspaceItemsState()
    const patches: Record<string, unknown>[] = []
    state.onChanged((patch) => patches.push(patch))

    expect(state.set('pub.docs', 'rev-1', 'ws-1', 'links', [sampleItem('a')])).toBe('ok')
    const afterWs1 = state.snapshot()
    expect(state.set('pub.docs', 'rev-1', 'ws-2', 'links', [sampleItem('b')])).toBe('ok')
    const afterWs2 = state.snapshot()
    expect(afterWs2['ws-1']).toBe(afterWs1['ws-1'])
    expect(afterWs2['ws-2']).not.toBe(afterWs1['ws-2'])

    expect(state.set('pub.docs', 'rev-1', 'ws-1', 'links', [])).toBe('ok')
    expect(state.snapshot()['ws-1']).toBeUndefined()
    expect(state.snapshot()['ws-2']).toBeDefined()
    expect(patches).toHaveLength(3)
    expect(Object.keys(patches[0]!)).toEqual(['ws-1'])
    expect(Object.keys(patches[1]!)).toEqual(['ws-2'])
    expect(patches[2]).toEqual({ 'ws-1': null })

    // Clearing an already-absent workspace does not notify.
    expect(state.set('pub.docs', 'rev-1', 'ws-1', 'links', [])).toBe('ok')
    expect(patches).toHaveLength(3)
  })

  it('prunes entries on revision or contentHash change and emits when [] clears a prior revision', () => {
    const state = new PluginWorkspaceItemsState()
    const patches: Record<string, unknown>[] = []
    state.onChanged((patch) => patches.push(patch))
    state.set('pub.docs', 'rev-1', 'ws-1', 'links', [sampleItem()])
    state.set('pub.other', 'rev-a', 'ws-1', 'notes', [sampleItem('n1')])

    state.prune((key) => (key === 'pub.docs' ? 'rev-2' : 'rev-a'))
    expect(Object.keys(state.snapshot()['ws-1'] ?? {})).toEqual(['pub.other\0notes'])

    // Writing [] with a new revision must still emit the dropped entries from the old revision.
    patches.length = 0
    state.set('pub.other', 'rev-b', 'ws-1', 'notes', [])
    expect(state.snapshot()['ws-1']).toBeUndefined()
    expect(patches).toEqual([{ 'ws-1': null }])

    expect(
      pluginWorkspaceItemsRevision({ rootDir: '/p', manifest: {}, contentHash: 'h1' })
    ).not.toBe(pluginWorkspaceItemsRevision({ rootDir: '/p', manifest: {}, contentHash: 'h2' }))
  })

  it('enforces the per-plugin tracked workspace cap and allows updating existing workspaces', () => {
    const state = new PluginWorkspaceItemsState()
    for (let i = 0; i < PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT; i += 1) {
      expect(state.set('pub.docs', 'rev-1', `ws-${i}`, 'links', [sampleItem()])).toBe('ok')
    }
    expect(state.set('pub.docs', 'rev-1', 'ws-overflow', 'links', [sampleItem()])).toBe(
      'workspace_limit'
    )
    expect(state.set('pub.docs', 'rev-1', 'ws-0', 'links', [sampleItem('updated')])).toBe('ok')
    expect(state.set('pub.docs', 'rev-1', 'ws-0', 'links', [])).toBe('ok')
    expect(state.set('pub.docs', 'rev-1', 'ws-overflow', 'links', [sampleItem()])).toBe('ok')
  })

  it('validates provider ownership, declared commands, and workspace limits in host bindings', () => {
    const workspaceItems = new PluginWorkspaceItemsState()
    const services = bindPluginHostServices({
      delegate: {
        resolveActiveWorktreeContext: async () => null,
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false })
      },
      pluginsDataDir: '/tmp/unused-plugin-data',
      workspaceItems,
      declaredWorkspaceItemProviderIds: ['links'],
      declaredCommandIds: ['docs.open'],
      workspaceItemsRevision: 'rev-1'
    })
    const set = services.workspaceItems?.set
    expect(set).toBeDefined()
    expect(set!('pub.docs', 'ws-1', undefined, [sampleItem()])).toEqual({ ok: true })
    expect(Object.keys(workspaceItems.snapshot()['ws-1'] ?? {})).toEqual(['pub.docs\0links'])

    expect(set!('pub.docs', 'ws-1', 'undeclared', [sampleItem()])).toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
    expect(
      set!('pub.docs', 'ws-2', 'links', [{ id: 'bad', text: 'Bad', command: 'other.cmd' }])
    ).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(workspaceItems.snapshot()['ws-2']).toBeUndefined()

    // `ws-1` is already tracked above, so add the remaining slots up to the limit.
    for (let i = 1; i < PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT; i += 1) {
      expect(set!('pub.docs', `ws-cap-${i}`, 'links', [sampleItem()])).toEqual({ ok: true })
    }
    expect(set!('pub.docs', 'ws-cap-overflow', 'links', [sampleItem()])).toMatchObject({
      ok: false,
      code: 'rate_limited'
    })
  })
})
