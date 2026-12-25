import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { usePageOpenTarget } from './page-open-target'

vi.mock('../../navigation/restore/launch-place-session', () => ({
  useRecordedPageSession: () => () => {}
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))
vi.mock('../../bots/core/host-bots-read', () => ({ ensureBotHomeChat: vi.fn() }))

const SESSION = '/h/h1/session/w1'
const TRAIL: string[] = [`${SESSION}?standalone=1`, '/h/h1/session/w2']

const mounted: ReturnType<typeof create>[] = []
afterEach(() => mounted.splice(0).forEach((renderer) => act(() => renderer.unmount())))

/** The shell's side of one screen: each `sessionId` is a new page document. */
function mountShell(route: BridgeInitRoute) {
  let target!: ReturnType<typeof usePageOpenTarget>
  let props = { route, sessionId: 'doc-1' }
  function Harness(next: typeof props) {
    target = usePageOpenTarget({
      ...next,
      hostId: 'h1',
      hostStatus: null,
      pageVersion: 99,
      isFocused: () => true,
      openNatively: () => {}
    })
    return null
  }
  let renderer!: ReturnType<typeof create>
  act(() => {
    renderer = create(createElement(Harness, props))
    mounted.push(renderer)
  })
  return {
    route: () => target.pageRoute,
    act: (run: (current: typeof target) => void) => act(() => run(target)),
    render(patch: Partial<typeof props>) {
      props = { ...props, ...patch }
      act(() => renderer.update(createElement(Harness, props)))
    }
  }
}

describe('the stack a replacement page rebuilds', () => {
  it('is what the lost page last reported, however often pages are lost', () => {
    const shell = mountShell({ pathname: SESSION })
    shell.act((target) => target.recordLocation(TRAIL[1], TRAIL))
    shell.render({ sessionId: 'doc-2' })
    // Lost again before it reported anything.
    shell.render({ sessionId: 'doc-3' })
    expect(shell.route().trail).toEqual(TRAIL)
    // A page that can't name its stack, or one from an older desktop.
    shell.act((target) => target.recordLocation(TRAIL[1]))
    shell.render({ sessionId: 'doc-4' })
    expect(shell.route().trail).toBeUndefined()
  })

  it('waits behind a tap for the bottom screen, which it would cover', () => {
    const shell = mountShell({ pathname: SESSION })
    shell.act((target) => target.recordLocation(TRAIL[1], TRAIL))
    const route = { pathname: SESSION, params: { paneKey: 'chat:1', paneIntent: 'i2' } }
    shell.render({ sessionId: 'doc-2', route })
    expect(shell.route()).toEqual(route)
  })

  it('is dropped when the page itself failed', () => {
    const shell = mountShell({ pathname: SESSION })
    shell.act((target) => target.recordLocation(TRAIL[1], TRAIL))
    shell.act((target) => target.pageLost(false))
    shell.render({ sessionId: 'doc-2' })
    expect(shell.route().trail).toBeUndefined()
  })
})
