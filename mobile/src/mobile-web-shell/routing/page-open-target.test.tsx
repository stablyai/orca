import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { usePageOpenTarget } from './page-open-target'

vi.mock('../../navigation/restore/launch-place-session', () => ({
  useRecordedPageSession: () => () => {}
}))

const SESSION = '/h/h1/session/w1'
const TRAIL = [`${SESSION}?standalone=1`, '/h/h1/session/w2']

const mounted: ReturnType<typeof create>[] = []
afterEach(() => mounted.splice(0).forEach((renderer) => act(() => renderer.unmount())))

/** The shell's side of one screen: each `sessionId` is a new page document. */
function mountShell(route: BridgeInitRoute) {
  let target!: ReturnType<typeof usePageOpenTarget>
  let props = { route, sessionId: 'doc-1' }
  function Harness(next: typeof props) {
    target = usePageOpenTarget({
      ...next,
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

  it.each<Record<string, string>>([
    { paneKey: 'chat:1', paneIntent: 'i2' },
    { open: '/h/h1/session/w3' }
  ])('gives way to a tap waiting for the page: %o', (tap) => {
    const shell = mountShell({ pathname: SESSION })
    shell.act((target) => target.recordLocation(TRAIL[1], TRAIL))
    shell.render({ sessionId: 'doc-2', route: { pathname: SESSION, params: tap } })
    expect(shell.route()).toEqual({ pathname: SESSION, params: tap })
  })

  it('is dropped when the page itself failed', () => {
    const shell = mountShell({ pathname: SESSION })
    shell.act((target) => target.recordLocation(TRAIL[1], TRAIL))
    shell.act((target) => target.forgetTrail())
    shell.render({ sessionId: 'doc-2' })
    expect(shell.route().trail).toBeUndefined()
  })
})
