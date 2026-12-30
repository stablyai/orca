import { createCipheriv } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { WeComInboundMessage } from '#shared/connector-bot-wecom-contract'
import { decodeWecomCallback } from '#shared/connector-bot-wecom-contract'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  decryptWecomMedia,
  prepareWecomInbound,
  wecomMediaKey,
  wecomMediaUrl,
  type WeComMediaFetcher
} from './wecom-media'

/** Long-connection aeskey: 32 bytes used directly (document 101463), not base64. */
const AESKEY = '0123456789abcdef0123456789abcdef'
const BASE64_AESKEY = Buffer.from(AESKEY).toString('base64')
const COS_HOST = 'ww-aibot-img-1258476243.cos.ap-guangzhou.myqcloud.com'
const COS_URL = `https://${COS_HOST}/BHoPdA3/7571665296904772241?sign=test-sign`
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40, 1)
])
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(24, 2)])

/** WeCom pads to a multiple of 32 bytes, not Node's 16-byte PKCS#7 default. */
function encrypt(plain: Buffer, aeskey = AESKEY): Buffer {
  const key = wecomMediaKey(aeskey)
  if (!key) {
    throw new Error('test key is not 32 bytes')
  }
  const pad = 32 - (plain.length % 32)
  const padded = Buffer.concat([plain, Buffer.alloc(pad, pad)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()])
}

const responseWith = (body: Buffer): Response =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fetcher needs only the fields the pipeline reads.
  ({
    ok: true,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body)
        controller.close()
      }
    })
  }) as unknown as Response

const callback = (body: Record<string, unknown>): WeComInboundMessage => {
  const message = decodeWecomCallback({
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'cb_1' },
    body: { msgid: 'm1', chattype: 'single', from: { userid: 'u1' }, ...body }
  })
  if (!message) {
    throw new Error('callback did not decode')
  }
  return message
}

const installStore = (stored: { name: string; bytes: Buffer }[]) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shared pipeline reads only storeFile.
  setAgentSessionAttachmentStore({
    storeFile: async (name: string, bytes: Buffer) => {
      stored.push({ name, bytes })
      return `/attachments/${name}`
    }
  } as never)
}

describe('WeCom inbound media', () => {
  afterEach(() => setAgentSessionAttachmentStore(null))

  it('accepts the official COS host and a direct 32-byte key', () => {
    expect(wecomMediaUrl(COS_URL)?.hostname).toBe(COS_HOST)
    expect(wecomMediaKey(AESKEY)).toEqual(Buffer.from(AESKEY))
    expect(wecomMediaKey(BASE64_AESKEY)).toEqual(Buffer.from(AESKEY))
    expect(decryptWecomMedia(encrypt(PNG), AESKEY)).toEqual(PNG)
    expect(decryptWecomMedia(encrypt(PNG, BASE64_AESKEY), BASE64_AESKEY)).toEqual(PNG)
  })

  it('refuses other hosts, non-HTTPS and bad keys', () => {
    expect(wecomMediaUrl('http://qpic.cn/pic')).toBeNull()
    expect(wecomMediaUrl('https://example.com/pic')).toBeNull()
    expect(wecomMediaUrl('https://evil.cos.ap-guangzhou.myqcloud.com/pic')).toBeNull()
    expect(wecomMediaUrl(`https://${COS_HOST}:8080/pic`)).toBeNull()
    expect(wecomMediaKey('too-short')).toBeNull()
    expect(() => decryptWecomMedia(Buffer.alloc(32, 0), 'too-short')).toThrow()
  })

  it('keeps the caption and hands a real-shaped picture to the agent', async () => {
    const stored: { name: string; bytes: Buffer }[] = []
    installStore(stored)
    const fetcher: WeComMediaFetcher = async () => responseWith(encrypt(PNG))
    const message = callback({
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: 'caption words' } },
          { msgtype: 'image', image: { url: COS_URL, aeskey: AESKEY } }
        ]
      },
      quote: { msgtype: 'text', text: { content: 'quoted words' } }
    })
    const prepared = await prepareWecomInbound({ message, text: message.text ?? '', fetcher })
    expect(prepared.text).toContain('caption words')
    expect(prepared.text).toContain('quoted words')
    expect(prepared.text).toContain('/attachments/image-1.png')
    expect(prepared.images).toEqual(['/attachments/image-1.png'])
    expect(prepared.failed).toBe(false)
    expect(stored[0]?.bytes).toEqual(PNG)
  })

  it('hands off a file and a video as saved paths without failing the turn', async () => {
    const stored: { name: string; bytes: Buffer }[] = []
    installStore(stored)
    const fetcher: WeComMediaFetcher = async (url) =>
      responseWith(encrypt(url.includes('video') ? PNG : PDF))
    const file = callback({
      msgtype: 'file',
      file: { url: COS_URL, aeskey: AESKEY }
    })
    const prepared = await prepareWecomInbound({ message: file, text: 'file words', fetcher })
    expect(prepared.failed).toBe(false)
    expect(prepared.text).toContain('file words')
    expect(prepared.text).toContain('/attachments/file-1')
    expect(stored[0]?.bytes).toEqual(PDF)

    const video = callback({
      msgtype: 'video',
      video: { url: `${COS_URL}-video`, aeskey: BASE64_AESKEY }
    })
    const second = await prepareWecomInbound({ message: video, text: 'video words', fetcher })
    expect(second.failed).toBe(false)
    expect(second.text).toContain('video words')
    expect(second.text).toContain('/attachments/video-1')
  })

  it('keeps quoted words in a plain text reply', async () => {
    const message = callback({
      msgtype: 'text',
      text: { content: 'what does that mean' },
      quote: { msgtype: 'text', text: { content: 'quoted passage' } }
    })
    const prepared = await prepareWecomInbound({ message, text: message.text ?? '' })
    expect(prepared.text).toContain('what does that mean')
    expect(prepared.text).toContain('quoted passage')
    expect(prepared.images).toEqual([])
    expect(prepared.failed).toBe(false)
  })

  it('reports a failed download instead of dropping the caption', async () => {
    setAgentSessionAttachmentStore(null)
    const fetcher: WeComMediaFetcher = async () => responseWith(Buffer.alloc(32, 0))
    const message = callback({
      msgtype: 'image',
      image: { url: COS_URL, aeskey: AESKEY }
    })
    const prepared = await prepareWecomInbound({ message, text: 'caption words', fetcher })
    expect(prepared.images).toEqual([])
    expect(prepared.failed).toBe(true)
    expect(prepared.text).toContain('caption words')
    expect(prepared.notice).toContain('Could not download')
  })
})
