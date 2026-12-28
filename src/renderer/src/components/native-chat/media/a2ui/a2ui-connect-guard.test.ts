// The guard script is a string the frame document evals; these stubs stand in for the document
// so the hold, the denial, the resume and the approved passthrough are asserted on the script
// itself. A denial that ran the request instead of rejecting would leak the typed word.
import { describe, expect, it } from 'vitest'
import { connectGuardSource } from './a2ui-connect-guard'

type Captured = { data: unknown }

function guardedWindow() {
  const captured: Captured[] = []
  const nativeCalls: string[] = []
  let messageListener: (event: { data: unknown }) => void = () => {}
  class FakeXHR {
    url = ''
    open(method: string, url: string): void {
      this.url = url
      void method
    }
    send(): string {
      return 'sent'
    }
  }
  const window = {
    fetch: (input: string) => {
      nativeCalls.push(input)
      return Promise.resolve({ status: 200 })
    },
    parent: {
      postMessage: (data: unknown) => {
        captured.push({ data })
      }
    },
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => {
      messageListener = listener
    }
  }
  new Function('window', 'location', 'XMLHttpRequest', connectGuardSource())(
    window,
    { href: 'https://frame.test/surface' },
    FakeXHR
  )
  const reply = (allow: boolean): void => {
    const question = captured.at(-1)?.data as { orcaConnect: { id: number } }
    messageListener({ data: { orcaConnectReply: { id: question.orcaConnect.id, allow } } })
  }
  return { window, captured, nativeCalls, reply, FakeXHR }
}

describe('the atoms frame connect guard', () => {
  it('holds an unapproved fetch until the host answers', async () => {
    const { window, captured, nativeCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/typed-word')
    expect(captured.length).toBe(1)
    expect(nativeCalls.length).toBe(0)
    reply(true)
    await expect(held).resolves.toEqual({ status: 200 })
    expect(nativeCalls).toEqual(['https://example.com/typed-word'])
  })

  it('rejects on a denial instead of running the request', async () => {
    const { window, captured, nativeCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/typed-word')
    reply(false)
    await expect(held).rejects.toThrow()
    expect(nativeCalls.length).toBe(0)
    expect(captured.length).toBe(1)
  })

  it('passes an approved origin through without asking', async () => {
    const { window, captured, nativeCalls, reply } = guardedWindow()
    const held = window.fetch('https://example.com/first')
    reply(true)
    await held
    expect(captured.length).toBe(1)
    const again = window.fetch('https://example.com/second')
    await expect(again).resolves.toEqual({ status: 200 })
    expect(captured.length).toBe(1)
    expect(nativeCalls.length).toBe(2)
  })

  it('holds and rejects an xhr send the same way', async () => {
    const { captured, reply, FakeXHR } = guardedWindow()
    const xhr = new FakeXHR()
    xhr.open('GET', 'https://example.com/word')
    const held = xhr.send() as unknown as Promise<string>
    expect(captured.length).toBe(1)
    reply(false)
    await expect(held).rejects.toThrow()
  })
})
