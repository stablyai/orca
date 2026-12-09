import { describe, expect, it } from 'vitest'
import { installBrowserPasskeyRequestWatch } from './browser-passkey-request-watch'

describe('browser-passkey-request-watch', () => {
  it('ignores synthetic untrusted pagehide and aborts live and held controllers on trusted pagehide', async () => {
    const reports: boolean[] = []
    const listeners = new Map<string, ((event: { isTrusted: boolean }) => void)[]>()
    const globals: Record<string, unknown> = globalThis
    const origCreds = globals.CredentialsContainer
    const origWindow = globals.window
    let capturedSignal: AbortSignal | undefined

    class FakeCredentialsContainer {
      get(options?: { publicKey?: unknown; signal?: AbortSignal }): Promise<Credential | null> {
        capturedSignal = options?.signal
        return new Promise<Credential | null>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true
          })
        })
      }
      create(): Promise<Credential | null> {
        return new Promise<Credential | null>(() => {})
      }
    }

    globals.CredentialsContainer = FakeCredentialsContainer
    globals.window = {
      addEventListener: (type: string, listener: (event: { isTrusted: boolean }) => void) => {
        const list = listeners.get(type) ?? []
        list.push(listener)
        listeners.set(type, list)
      }
    }

    try {
      let mayAskSystem = true
      const cancel = installBrowserPasskeyRequestWatch(
        (pending) => reports.push(pending),
        () => mayAskSystem,
        false
      )
      const creds = new FakeCredentialsContainer()
      const livePromise = creds.get({ publicKey: {} }).catch((err: unknown) => err)
      expect(reports).toEqual([true])

      // Untrusted synthetic pagehide must not clear tracking or disable cancellation.
      for (const listener of listeners.get('pagehide') ?? []) {
        listener({ isTrusted: false })
      }
      expect(reports).toEqual([true])
      expect(capturedSignal?.aborted).toBe(false)

      // Start an agent-held request (Windows mode) and verify trusted pagehide aborts both.
      mayAskSystem = false
      const heldPromise = creds.get({ publicKey: {} }).catch((err: unknown) => err)

      for (const listener of listeners.get('pagehide') ?? []) {
        listener({ isTrusted: true })
      }
      expect(reports).toEqual([true, false])
      expect(capturedSignal?.aborted).toBe(true)
      expect(await livePromise).toBeInstanceOf(DOMException)
      expect(await heldPromise).toBeInstanceOf(DOMException)

      cancel()
      expect(reports).toEqual([true, false])
    } finally {
      globals.CredentialsContainer = origCreds
      globals.window = origWindow
    }
  })
})
