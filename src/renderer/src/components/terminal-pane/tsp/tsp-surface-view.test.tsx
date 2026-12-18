// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { TspHostSession } from '../../../../../shared/tsp/tsp-host-session'
import { TspSurfaceView } from './TspSurfaceView'

function openSession(): TspHostSession {
  const session = new TspHostSession({
    write: () => {},
    kinds: ['col', 'text'],
    features: [],
    term: { name: 'orca' },
    getHelloContext: () => ({ cols: 80, dark: true, reduceMotion: false, hour12: false }),
    replyEncoding: 'apc'
  })
  const send = (verb: string, body: unknown): void => {
    session.handleApc(`sp;${verb};${JSON.stringify(body)}`)
  }
  send('q', { q: 'hello', v: [1] })
  send('o', { id: 's1', mode: 'inline' })
  send('f', { sf: 's1', s: 1, ops: [['add', 'main', 's1', null, { id: 'main', k: 'col' }]] })
  return session
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TspSurfaceView', () => {
  it('reveals a node added by the same frame once it is drawn', () => {
    const session = openSession()
    const revealed: string[] = []
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
      this: HTMLElement
    ) {
      revealed.push(this.dataset.tspId ?? '')
    })
    render(<TspSurfaceView session={session} surface={session.getSurfaces()[0]} />)
    act(() => {
      session.handleApc(
        `sp;f;${JSON.stringify({
          sf: 's1',
          s: 2,
          ops: [
            ['add', 'n', 'main', null, { id: 'n', k: 'text', p: { text: 'hi' } }],
            ['reveal', 'n', 'start']
          ]
        })}`
      )
    })
    expect(revealed).toEqual(['n'])
  })
})
