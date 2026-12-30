import { describe, expect, it } from 'vitest'
import { createMediaRangeResponse } from './media-range-response'

const CONTENT = new TextEncoder().encode('0123456789')

function reader(bytes = CONTENT) {
  return {
    size: bytes.byteLength,
    read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
    close: async () => {}
  }
}

function request(range?: string): Request {
  return new Request('https://orca.local/media', {
    headers: range === undefined ? undefined : { range }
  })
}

async function body(response: Response): Promise<string> {
  return new TextDecoder().decode(await response.arrayBuffer())
}

describe('createMediaRangeResponse', () => {
  it('serves a single byte range', async () => {
    const response = await createMediaRangeResponse(request('bytes=2-5'), 'video/mp4', reader())
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await body(response)).toBe('2345')
  })

  it('ignores a multi-range request instead of rejecting it', async () => {
    const response = await createMediaRangeResponse(
      request('bytes=0-1, 4-5'),
      'video/mp4',
      reader()
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-range')).toBeNull()
    expect(await body(response)).toBe('0123456789')
  })

  it('still rejects an unsatisfiable range', async () => {
    const response = await createMediaRangeResponse(request('bytes=20-30'), 'video/mp4', reader())
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe('bytes */10')
  })
})
