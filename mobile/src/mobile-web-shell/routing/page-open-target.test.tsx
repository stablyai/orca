import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { usePageOpenTarget } from './page-open-target'

const SESSION = '/h/h1/session/w1'
const TRAIL = [`${SESSION}?name=a`, '/h/h1/tasks', '/h/h1/session/w2?name=b']

const mounted: ReturnType<typeof create>[] = []
afterEach(() => mounted.splice(0).forEach((renderer) => act(() => renderer.unmount())))

/** The shell's side of one screen across page documents: each `sessionId` is a new document. */
function mountShell(initial: BridgeInitRoute) {
  let target!: ReturnType<typeof usePageOpenTarget>
  let props = { route: initial, sessionId: 'doc-1' }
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
    get target() {
      return target
    },
    render(patch: Partial<typeof props>) {
      props = { ...props, ...patch }
      act(() => renderer.update(createElement(Harness, props)))
    }
  }
}

describe('usePageOpenTarget stack restore', () => {
  it('drops the old stack once a replacement page takes a newer tap', () => {
    const shell = mountShell({ pathname: SESSION })
    act(() => shell.target.recordLocation(TRAIL[2], TRAIL))
    const tap = '/h/h1/session/w3'
    shell.render({ route: { pathname: SESSION, params: { open: tap } } })
    act(() => shell.target.onRouteParamClear('open', tap))
    shell.render({ route: { pathname: SESSION } })
    // Lost again before the page reports where the tap took it.
    shell.render({ sessionId: 'doc-2' })
    expect(shell.target.pageRoute.trail).toBeUndefined()
  })

  it('drops the stack for a tap on the same session on another server', () => {
    const shell = mountShell({ pathname: SESSION })
    act(() => shell.target.recordLocation(TRAIL[2], TRAIL))
    const tap = `${TRAIL[2]}&executionHost=runtime%3Ae1`
    shell.render({ route: { pathname: SESSION, params: { open: tap } } })
    act(() => shell.target.onRouteParamClear('open', tap))
    shell.render({ route: { pathname: SESSION } })
    shell.render({ sessionId: 'doc-2' })
    expect(shell.target.pageRoute.trail).toBeUndefined()
  })

  it('keeps the stack when the page only takes back the last place or a tap for the top screen', () => {
    const shell = mountShell({ pathname: SESSION })
    act(() => shell.target.recordLocation(TRAIL[2], TRAIL))
    shell.render({ sessionId: 'doc-2' })
    act(() => shell.target.onRouteParamClear('open', `${SESSION}`))
    shell.render({ route: { pathname: SESSION, params: { open: TRAIL[2] } } })
    act(() => shell.target.onRouteParamClear('open', TRAIL[2]))
    shell.render({ route: { pathname: SESSION } })
    shell.render({ sessionId: 'doc-3' })
    expect(shell.target.pageRoute.trail).toEqual(TRAIL)
  })

  it('does not replay the screen’s spent one-shot params beside a rebuilt stack', () => {
    const route = {
      pathname: '/h/h1/automations',
      params: { server: 's', new: '1', automation: 'x' }
    }
    const shell = mountShell(route)
    act(() => shell.target.recordLocation(TRAIL[1], ['/h/h1/automations?server=s', TRAIL[1]]))
    shell.render({ sessionId: 'doc-2' })
    expect(shell.target.pageRoute.params).toEqual({ server: 's' })
  })
})
