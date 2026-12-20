// @vitest-environment happy-dom

import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { usePluginDeclarativeTree } from './use-plugin-declarative-tree'

afterEach(() => vi.unstubAllGlobals())

// The guest drops older handler tables on ack, so an early ack loses edits made before the commit.
it('accepts a render only once its tree is on screen', async () => {
  let frame: FrameRequestCallback = () => {}
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frame = callback
    return 1
  })
  const container = document.createElement('div')
  const onScreenAtAck: (string | null)[] = []
  const send = (): void => void onScreenAtAck.push(container.textContent)
  let channel!: ReturnType<typeof usePluginDeclarativeTree>['channel']
  function Probe(): React.JSX.Element {
    const state = usePluginDeclarativeTree(send)
    channel = state.channel
    return <div>{state.rendered?.revision}</div>
  }
  const root = createRoot(container)
  root.render(<Probe />)
  await vi.waitFor(() => expect(channel).toBeDefined())

  channel.onRender({ document: 'doc', revision: 1, tree: null })
  frame(0)

  await vi.waitFor(() => expect(onScreenAtAck).toEqual(['1']))
  root.unmount()
})
