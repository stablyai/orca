import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { requestServeSimAccessibilityTree } from './serve-sim-accessibility-tree'

afterEach(() => setMainHttpClient(null))

it('caps a failed AX body without splitting an emoji in its error', async () => {
  setMainHttpClient({
    fetch: async () => new Response(`${'a'.repeat(511)}😀rest`, { status: 500 }),
    proxySession: () => null
  })
  await expect(requestServeSimAccessibilityTree('http://127.0.0.1:9/ax')).rejects.toThrow(
    `serve-sim AX request failed (500): ${'a'.repeat(511)}.`
  )
})
