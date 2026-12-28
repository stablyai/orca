// The guard script is a string the frame document evals; these stubs stand in for the document
// so the hold, the denial, the resume and the approved passthrough are asserted on the script
// itself. A denial that ran the request instead of rejecting would leak the typed word, and a
// guarded request that followed redirects would leak it past an approved endpoint — the stubs
// record every native call so both regressions fail here.
import { describe, expect, it } from 'vitest'
import { connectGuardSource } from './a2ui-connect-guard'

type Captured = { data: unknown }
type FetchCall = { url: string; init: unknown }

function guardedWindow() {
  const captured: Captured[] = []
  const fetchCalls: FetchCall[] = []
  const sends: string[] = []
  const listeners = new Map<string, ((event: { data: unknown }) => void)[]>()
  class FakeXHR {
    url = ''
    open(method: string, url: string): void {
      this.url = url
      void method
    }
    send(): string {
      sends.push(this.url)
      return 'sent'
    }
  }
  const window = {
    fetch: (input: string, init?: unknown) => {
      fetchCalls.push({ url: input, init })
      return Promise.resolve({ status: 200, text: () => Promise.resolve('body') })
    },
    parent: {
      postMessage: (data: unknown) => {
        captured.push({ data })
      }
    },
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
      const group = listeners.get(type)
      if (group === undefined) {
        listeners.set(type, [listener])
      } else {
        group.push(listener)
      }
    }
  }
  new Function('window', 'location', 'XMLHttpRequest', connectGuardSource('test-proof'))(
    window,
    { href: 'https://frame.test/surface' },
    FakeXHR
  )
  const reply = (allow: boolean): void => {
    const question = captured.at(-1)?.data as { orcaConnect: { id: number } }
    dispatch({ orcaConnectReply: { id: question.orcaConnect.id, allow } }, window.parent)
  }
  const dispatch = (data: unknown, source: unknown): void => {
    for (const listener of listeners.get('message') ?? []) {
      listener({ data, source } as { data: unknown })
    }
  }
  return { window, captured, fetchCalls, sends, reply, dispatch, FakeXHR }
}

describe('the atoms frame connect guard', () => {
  it('holds an unapproved fetch until the host answers', async () => {
    const { window, captured, fetchCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/typed-word')
    expect(captured.length).toBe(1)
    expect(fetchCalls.length).toBe(0)
    reply(true)
    await expect(held).resolves.toEqual({ status: 200, text: expect.anything() })
    expect(fetchCalls.length).toBe(1)
  })

  it('rejects on a denial instead of running the request', async () => {
    const { window, captured, fetchCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/typed-word')
    reply(false)
    await expect(held).rejects.toThrow()
    expect(fetchCalls.length).toBe(0)
    expect(captured.length).toBe(1)
  })

  it('passes an approved origin through without asking, still redirect-safe', async () => {
    const { window, captured, fetchCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/first')
    reply(true)
    await held
    expect(captured.length).toBe(1)
    const again = window.fetch('https://example.com/second')
    await expect(again).resolves.toEqual({ status: 200, text: expect.anything() })
    expect(captured.length).toBe(1)
    expect(fetchCalls.length).toBe(2)
    // A redirect from the approved endpoint must stop at the approved hop: every guarded
    // request, asked or not, goes out with manual redirect following.
    expect(fetchCalls[0]!.init).toMatchObject({ redirect: 'manual' })
    expect(fetchCalls[1]!.init).toMatchObject({ redirect: 'manual' })
  })

  it('holds and rejects an xhr send, mediating the release through fetch', async () => {
    const { captured, fetchCalls, sends, reply, FakeXHR } = guardedWindow()
    const xhr = new FakeXHR()
    xhr.open('GET', 'https://example.com/word')
    const held = xhr.send() as unknown as Promise<undefined>
    expect(captured.length).toBe(1)
    expect(sends.length).toBe(0)
    reply(true)
    await held
    // The mediated release fetches manually; the caller's own native send never runs, so a
    // send-before-the-question regression would show here.
    expect(sends.length).toBe(0)
    expect(fetchCalls.length).toBe(1)
    expect(fetchCalls[0]).toMatchObject({ url: 'https://example.com/word' })
    expect(fetchCalls[0]!.init).toMatchObject({ redirect: 'manual', method: 'GET' })
  })

  it('rejects a denied xhr send without sending it', async () => {
    const { captured, fetchCalls, sends, reply, FakeXHR } = guardedWindow()
    const xhr = new FakeXHR()
    xhr.open('POST', 'https://example.com/word')
    const held = xhr.send() as unknown as Promise<undefined>
    expect(sends.length).toBe(0)
    expect(fetchCalls.length).toBe(0)
    reply(false)
    await expect(held).rejects.toThrow()
    // Neither the native send nor a mediated fetch ran: the denial rejects before anything goes.
    expect(sends.length).toBe(0)
    expect(fetchCalls.length).toBe(0)
    expect(captured.length).toBe(1)
  })

  it('accepts a reply only from the parent window', async () => {
    const { window, dispatch, fetchCalls } = guardedWindow()
    const held = window.fetch('https://example.com/typed-word')
    // A stranger window guessing the small sequential id releases nothing.
    dispatch({ orcaConnectReply: { id: 1, allow: true } }, {})
    expect(fetchCalls.length).toBe(0)
    dispatch({ orcaConnectReply: { id: 1, allow: true } }, window.parent)
    await expect(held).resolves.toEqual({ status: 200, text: expect.anything() })
    expect(fetchCalls.length).toBe(1)
  })

  it('mediates a no-cors submission through the parent', async () => {
    const { window, captured, fetchCalls, dispatch } = guardedWindow()
    // no-cors fetch rejects under manual redirects, so the submission goes to the parent,
    // which fetches it cors and redirect manual: the word still reaches the wire.
    const held = window.fetch('https://example.com/word', { mode: 'no-cors' })
    const question = captured.at(-1)?.data as { orcaConnect: { id: number } }
    dispatch({ orcaConnectReply: { id: question.orcaConnect.id, allow: true } }, window.parent)
    await expect(held).resolves.toEqual({ status: 0 })
    expect(fetchCalls.length).toBe(0)
    const submit = captured.at(-1)?.data as { orcaSubmit: { url: string; proof: string } }
    expect(submit.orcaSubmit.url).toBe('https://example.com/word')
    expect(submit.orcaSubmit.proof).toBe('test-proof')
  })
})
