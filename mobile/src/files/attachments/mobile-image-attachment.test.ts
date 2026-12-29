import { describe, expect, it, vi } from 'vitest'
import type { PickedMobileImage } from '../../platform/media-picking/media-picker-contract'
import type { RpcResponse, RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import { attachMobileImageToTerminal } from './mobile-image-attachment'
import type { MobileClipboardImageRpcSender } from './mobile-clipboard-image-operations'

const ok = (id: string, result: unknown): RpcSuccess => ({ id, ok: true, result })
const noChunkedUpload: RpcResponse = {
  id: 'start',
  ok: false,
  error: { code: 'method_not_found', message: 'unsupported' }
}

function scriptedClient(responses: RpcResponse[]): MobileClipboardImageRpcSender & {
  readonly calls: { readonly method: string; readonly params: unknown }[]
} {
  const calls: { readonly method: string; readonly params: unknown }[] = []
  return {
    calls,
    sendRequest: vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params })
      const next = responses.shift()
      if (!next) {
        throw new Error(`unexpected request: ${method}`)
      }
      return next
    })
  }
}

function sentTerminalTexts(
  calls: readonly { readonly method: string; readonly params: unknown }[]
): string[] {
  return calls
    .filter((call) => call.method === 'terminal.send')
    .map((call) => {
      const params = call.params
      if (
        typeof params !== 'object' ||
        params === null ||
        !('text' in params) ||
        typeof params.text !== 'string'
      ) {
        throw new Error('Expected terminal.send text param')
      }
      return params.text
    })
}

describe('attachMobileImageToTerminal', () => {
  it('uploads picked images in order and pastes bracketed paths with trailing space after the batch for attachment agents', async () => {
    const client = scriptedClient([
      noChunkedUpload,
      ok('save-1', '/tmp/first.png'),
      noChunkedUpload,
      ok('save-2', '/tmp/my second.png'),
      noChunkedUpload,
      ok('save-3', '/tmp/third.png'),
      ok('send-1', { send: { accepted: true } }),
      ok('send-2', { send: { accepted: true } }),
      ok('send-3', { send: { accepted: true } })
    ])
    const onUploadStart = vi.fn()
    const beforeTerminalSend = vi.fn(async () => true)
    async function* picked(): AsyncGenerator<PickedMobileImage> {
      yield { base64: 'AAAA' }
      yield { base64: 'BBBB' }
      yield { base64: 'CCCC' }
    }

    const attached = await attachMobileImageToTerminal('library', {
      client,
      agent: 'codex',
      terminal: 'term-1',
      deviceToken: 'device-1',
      getConnectionId: async () => 'conn-1',
      pickImages: () => picked(),
      onUploadStart,
      beforeTerminalSend
    })

    expect(attached).toBe(true)
    expect(onUploadStart).toHaveBeenCalledTimes(1)
    expect(beforeTerminalSend).toHaveBeenCalledTimes(1)
    expect(sentTerminalTexts(client.calls)).toEqual([
      '\x1b[200~/tmp/first.png\x1b[201~',
      '\x1b[200~/tmp/my\\ second.png\x1b[201~',
      '\x1b[200~/tmp/third.png\x1b[201~ '
    ])
  })

  it('stops iterating, cleans up the picker stream, and skips pasting when the terminal stops being current', async () => {
    const client = scriptedClient([noChunkedUpload, ok('save-1', '/tmp/first.png')])
    let current = true
    let cleanedUp = false
    async function* stream(): AsyncGenerator<PickedMobileImage> {
      try {
        yield { base64: 'AAAA' }
        current = false
        yield { base64: 'BBBB' }
      } finally {
        cleanedUp = true
      }
    }

    const attached = await attachMobileImageToTerminal('library', {
      client,
      agent: 'claude',
      terminal: 'term-stale',
      deviceToken: null,
      getConnectionId: async () => null,
      pickImages: () => stream(),
      isCurrent: () => current
    })

    expect(attached).toBe(false)
    expect(cleanedUp).toBe(true)
    expect(sentTerminalTexts(client.calls)).toEqual([])
  })
})
