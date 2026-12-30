import { describe, expect, it, vi } from 'vitest'
import {
  fitMobileAgentImages,
  MobileImageCountError
} from '../../../../files/attachments/mobile-agent-image-fit'
import { LogicalClientSuspendedError } from '../../../../transport/connection/logical-client-suspended-error'
import { markRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import { uploadMobileNativeChatImages } from './mobile-native-chat-image-attachment'

// Drives the real chunked upload through a host that drops mid-pick, as a Wi-Fi to cellular switch does.
const ok = (result: unknown): RpcResponse => ({ id: 'reply', ok: true, result })
const photos = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ base64: `QUJD${index}`.padEnd(8, 'A') }))

function flakyHost(failures: Error[]) {
  let uploads = 0
  const sendRequest = vi.fn(async (method: string): Promise<RpcResponse> => {
    switch (method) {
      case 'clipboard.startImageUpload':
        uploads += 1
        return ok({ uploadId: `upload-${uploads}` })
      case 'clipboard.appendImageUploadChunk': {
        // The third photo's upload meets the switch; failures queue up for the attempts that follow.
        const failure = uploads >= 3 ? failures.shift() : undefined
        if (failure) {
          throw failure
        }
        return ok({})
      }
      case 'clipboard.commitImageUpload':
        return ok(`/tmp/photo-${uploads}.png`)
      case 'clipboard.abortImageUpload':
        return ok({})
      default:
        throw new Error(`unexpected request: ${method}`)
    }
  })
  return { client: { sendRequest }, sendRequest }
}

const connectionClosed = () => markRpcDeliveryUnknown(new Error('Connection closed'))

function upload(host: ReturnType<typeof flakyHost>, waitForReconnect: () => Promise<boolean>) {
  const uploaded: string[] = []
  const run = uploadMobileNativeChatImages('library', {
    client: host.client,
    getConnectionId: async () => null,
    waitForReconnect,
    pickImages: () => photos(8),
    onImageUploaded: ({ path }) => {
      uploaded.push(path)
    }
  })
  return { run, uploaded }
}

it.each([0, 1])('keeps a video when a tall screenshot cannot fit in %i slots', async (slots) => {
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 1000
      naturalHeight = 4000
      async decode() {}
    }
  )
  try {
    const files: string[] = []
    const run = uploadMobileNativeChatImages('library', {
      client: flakyHost([]).client,
      attachmentSessionId: 'session',
      getConnectionId: async () => null,
      remainingImageSlots: () => slots,
      fitImages: fitMobileAgentImages,
      pickImages: () => [
        { base64: 'AAAA', hasMore: true },
        { base64: 'BBBB', fileName: 'recording.mov', mime: 'video/quicktime' }
      ],
      uploadFile: async (file) => {
        files.push(file.fileName)
      }
    })

    await expect(run).rejects.toBeInstanceOf(MobileImageCountError)
    expect(files).toEqual(['recording.mov'])
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('a pick that crosses a network switch', () => {
  it('lands every photo once the connection is back', async () => {
    const host = flakyHost([connectionClosed(), new LogicalClientSuspendedError()])
    const waitForReconnect = vi.fn(async () => true)
    const { run, uploaded } = upload(host, waitForReconnect)

    await expect(run).resolves.toHaveLength(8)
    expect(uploaded).toHaveLength(8)
    expect(waitForReconnect).toHaveBeenCalledTimes(2)
  })

  it('keeps the photos already uploaded when the connection does not come back', async () => {
    const host = flakyHost([connectionClosed()])
    const { run, uploaded } = upload(host, async () => false)

    await expect(run).rejects.toThrow('Connection closed')
    expect(uploaded).toEqual(['/tmp/photo-1.png', '/tmp/photo-2.png'])
  })

  it('stops sending one photo again after a bounded number of reconnects', async () => {
    const host = flakyHost(Array.from({ length: 10 }, connectionClosed))
    const waitForReconnect = vi.fn(async () => true)
    const { run, uploaded } = upload(host, waitForReconnect)

    await expect(run).rejects.toThrow('Connection closed')
    expect(uploaded).toHaveLength(2)
    expect(waitForReconnect).toHaveBeenCalledTimes(2)
  })
})
