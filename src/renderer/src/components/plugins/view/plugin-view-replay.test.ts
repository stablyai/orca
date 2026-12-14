import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePluginDeclarativeTree } from '../../../../../shared/plugins/declarative/plugin-declarative-tree'
import { usePluginShotReplayStore } from '@/store/plugins/capture/plugin-shot-replay'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { replayPluginPanel } from './plugin-view-replay'

describe('replayPluginPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    usePluginShotReplayStore.getState().clear()
    usePluginViewCaptureStore.getState().end()
  })

  it('draws the tree main validated without dropping a refused prop reason', async () => {
    const parsed = parsePluginDeclarativeTree({
      type: 'Stack',
      children: [
        { type: 'Tree', props: { items: [] } },
        { type: 'Text', children: ['Still visible'] },
        { type: 'FutureWidget' }
      ]
    })
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    const rect = { x: 0, y: 0, width: 320, height: 40 }
    vi.stubGlobal('window', { innerWidth: 1024 })
    vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
      callback(0)
      return 0
    })
    vi.stubGlobal('document', {
      querySelector: () => ({ getBoundingClientRect: () => rect }),
      documentElement: { classList: { contains: () => false } }
    })

    const reply = await replayPluginPanel({
      kind: 'replay-panel',
      requestId: 'replay-1',
      replay: { tree: parsed.tree, width: 320, timeoutMs: 1000 }
    })

    expect(reply).toMatchObject({ requestId: 'replay-1', ok: true })
    expect(usePluginShotReplayStore.getState().preview?.tree).toEqual({
      type: 'Stack',
      props: {},
      children: [
        {
          type: 'Unsupported',
          props: { name: 'Tree', reason: 'missing required label' },
          children: []
        },
        { type: 'Text', props: {}, children: ['Still visible'] },
        { type: 'Unsupported', props: { name: 'FutureWidget' }, children: [] }
      ]
    })
  })
})
