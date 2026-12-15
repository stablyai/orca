import { createCipheriv } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import { MAX_INBOUND_FILE_BYTES } from '../external-conversations/connector-file-limits'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import type { WeixinCdnMediaRef, WeixinMessage, WeixinMessageItem } from './weixin-api-types'
import { WEIXIN_MEDIA_NOTICES, prepareWeixinMedia } from './weixin-media'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64'
)
const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
/** base64 of the 32 hex characters, the encoding the senders use for files, voice and video. */
const KEY_AS_BASE64_HEX = Buffer.from(KEY.toString('hex'), 'ascii').toString('base64')
const MIB = 1024 * 1024

function encrypt(plaintext: Buffer, key: Buffer = KEY): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(plaintext), cipher.final()])
}

function message(item: WeixinMessageItem, patch: Partial<WeixinMessage> = {}): WeixinMessage {
  return {
    message_id: 501,
    from_user_id: 'wxid_owner',
    message_type: 1,
    context_token: 'ctx-1',
    item_list: [item],
    ...patch
  }
}

function image(item: { media?: WeixinCdnMediaRef; aeskey?: string; mid_size?: number }) {
  return { type: 2, image_item: item } satisfies WeixinMessageItem
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'weixin-media-'))
  const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
  vi.spyOn(attachments, 'getAgentSessionAttachmentStore').mockReturnValue(store)
  const server = new FakeWeixinServer()
  const base = await server.start()
  cleanups.push(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const cdn = { cdnBaseUrl: `${base}/c2c`, allowLoopbackCdn: true }
  return { dir, store, server, base, cdn }
}

function savedPath(line: string | undefined): string {
  const path = /, saved at (.+)\]$/.exec(line ?? '')?.[1]
  expect(path).toBeTruthy()
  return path!
}

describe('prepareWeixinMedia', () => {
  it('decrypts an image with the base64 raw key, saves it and lists a readable path', async () => {
    const { server, cdn, dir } = await harness()
    const ciphertext = encrypt(PNG)
    server.queueCdnDownload('img-1', ciphertext)
    const prepared = await prepareWeixinMedia(
      message(
        image({
          mid_size: ciphertext.length,
          media: { encrypt_query_param: 'img-1', aes_key: KEY.toString('base64') }
        })
      ),
      cdn
    )
    expect(prepared.notices).toEqual([])
    const line = prepared.lines.join('\n')
    expect(line).toMatch(/^\[image: weixin-image-501-0\.png \(\d+ bytes\), saved at .+\]$/)
    const path = savedPath(prepared.lines.at(-1))
    expect(path.startsWith(dir)).toBe(true)
    expect(readFileSync(path).equals(PNG)).toBe(true)
  })

  it('prefers the full URL, and builds one from the CDN base and query param otherwise', async () => {
    const { server, cdn, base } = await harness()
    const ciphertext = encrypt(PNG)
    server.queueCdnDownload('full-1', ciphertext)
    server.queueCdnDownload('param-2', ciphertext)
    const key = KEY.toString('base64')
    await prepareWeixinMedia(
      message(
        image({
          media: {
            encrypt_query_param: 'param-1',
            full_url: `${base}/c2c/full-download?encrypted_query_param=full-1`,
            aes_key: key
          }
        })
      ),
      cdn
    )
    expect(server.cdnReads()).toEqual([{ path: '/c2c/full-download', param: 'full-1' }])
    await prepareWeixinMedia(
      message(image({ media: { encrypt_query_param: 'param-2', aes_key: key } })),
      cdn
    )
    expect(server.cdnReads().at(-1)).toEqual({ path: '/c2c/download', param: 'param-2' })
  })

  it('decodes image_item.aeskey ahead of media.aes_key, and either base64 or hex spelling', async () => {
    const { server, cdn } = await harness()
    const ciphertext = encrypt(PNG)
    server.queueCdnDownload('hex-image', ciphertext)
    server.queueCdnDownload('hex-file', ciphertext)
    const fromHex = await prepareWeixinMedia(
      message(
        image({
          aeskey: KEY.toString('hex'),
          media: {
            encrypt_query_param: 'hex-image',
            // The wrong key in the other field must not win.
            aes_key: Buffer.alloc(16, 7).toString('base64')
          }
        })
      ),
      cdn
    )
    expect(fromHex.notices).toEqual([])
    expect(readFileSync(savedPath(fromHex.lines.at(-1))).equals(PNG)).toBe(true)
    const fromBase64Hex = await prepareWeixinMedia(
      message({
        type: 4,
        file_item: {
          file_name: 'notes.txt',
          media: { encrypt_query_param: 'hex-file', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(fromBase64Hex.notices).toEqual([])
    expect(readFileSync(savedPath(fromBase64Hex.lines.at(-1))).equals(PNG)).toBe(true)
  })

  it('takes an image without any key as plaintext, and skips one over the per-file cap', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('plain-image', PNG)
    const plain = await prepareWeixinMedia(
      message(image({ media: { encrypt_query_param: 'plain-image' } })),
      cdn
    )
    expect(plain.notices).toEqual([])
    expect(readFileSync(savedPath(plain.lines.at(-1))).equals(PNG)).toBe(true)
    const oversized = await prepareWeixinMedia(
      message({
        type: 4,
        file_item: {
          file_name: 'huge.bin',
          len: String(MAX_INBOUND_FILE_BYTES + 1),
          media: { encrypt_query_param: 'never-fetched', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(oversized.lines).toEqual([])
    expect(oversized.notices).toEqual([WEIXIN_MEDIA_NOTICES.oversize])
    expect(server.cdnReads().map((read) => read.param)).toEqual(['plain-image'])
  })

  // This case really moves 21 MiB of ciphertext through the CDN path, past the default budget.
  it("caps one message's attachments in total on top of the per-file cap", async () => {
    const { server, cdn } = await harness()
    const big = Buffer.alloc(MAX_INBOUND_FILE_BYTES, 1)
    server.queueCdnDownload('first', encrypt(big))
    server.queueCdnDownload('second', encrypt(Buffer.alloc(MIB, 2)))
    const file = (param: string, len: number): WeixinMessageItem => ({
      type: 4,
      file_item: {
        file_name: `${param}.bin`,
        len: String(len),
        media: { encrypt_query_param: param, aes_key: KEY_AS_BASE64_HEX }
      }
    })
    const prepared = await prepareWeixinMedia(
      message(file('first', MAX_INBOUND_FILE_BYTES), {
        item_list: [
          file('first', MAX_INBOUND_FILE_BYTES),
          file('second', MIB),
          file('third', MAX_INBOUND_FILE_BYTES)
        ]
      }),
      cdn
    )
    expect(prepared.lines).toHaveLength(2)
    expect(prepared.notices).toEqual([WEIXIN_MEDIA_NOTICES.total])
    expect(server.cdnReads().map((read) => read.param)).toEqual(['first', 'second'])
  }, 30_000)

  it('says so when a download fails, when decryption fails, and when nothing was stored', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('refused', Buffer.alloc(0), { status: 500 })
    const failed = await prepareWeixinMedia(
      message(
        image({ media: { encrypt_query_param: 'refused', aes_key: KEY.toString('base64') } })
      ),
      cdn
    )
    expect(failed.notices).toEqual([WEIXIN_MEDIA_NOTICES.undownloadable])
    server.queueCdnDownload('garbage', Buffer.alloc(24, 3))
    const undecryptable = await prepareWeixinMedia(
      message(
        image({ media: { encrypt_query_param: 'garbage', aes_key: KEY.toString('base64') } })
      ),
      cdn
    )
    expect(undecryptable.notices).toEqual([WEIXIN_MEDIA_NOTICES.undecryptable])
    server.queueCdnDownload('no-disk', encrypt(PNG))
    const unstoreable = await prepareWeixinMedia(
      message(
        image({ media: { encrypt_query_param: 'no-disk', aes_key: KEY.toString('base64') } })
      ),
      {
        ...cdn,
        store: () => ({
          storeFile: () => Promise.reject(new Error('disk is full'))
        })
      }
    )
    expect(unstoreable.lines).toEqual([])
    expect(unstoreable.notices).toEqual([WEIXIN_MEDIA_NOTICES.storage])
  })

  it('keeps a missing reference readable, and never fetches a URL that is not an official host', async () => {
    const { server, cdn } = await harness()
    const missing = await prepareWeixinMedia(message(image({})), cdn)
    expect(missing.notices).toEqual([WEIXIN_MEDIA_NOTICES.noRef])
    expect(missing.lines).toEqual([])
    const untrusted = await prepareWeixinMedia(
      message(
        image({
          media: { full_url: 'https://example.test/download?x=1', aes_key: KEY.toString('base64') }
        })
      ),
      cdn
    )
    expect(untrusted.notices).toEqual([WEIXIN_MEDIA_NOTICES.noRef])
    expect(server.cdnReads()).toEqual([])
  })

  it('uses a voice transcript as the turn body, and says so when WeChat sent none', async () => {
    const { server, cdn } = await harness()
    const transcribed = await prepareWeixinMedia(
      message({
        type: 3,
        voice_item: {
          text: '把构建跑一遍',
          media: { encrypt_query_param: 'voice', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(transcribed.lines).toEqual(['[voice message, transcript from WeChat]', '把构建跑一遍'])
    expect(transcribed.notices).toEqual([])
    expect(server.cdnReads()).toEqual([])
    const silent = await prepareWeixinMedia(
      message({ type: 3, voice_item: { media: { encrypt_query_param: 'voice' } } }),
      cdn
    )
    expect(silent.lines).toEqual([])
    expect(silent.notices).toEqual([WEIXIN_MEDIA_NOTICES.voiceNoTranscript])
    expect(server.cdnReads()).toEqual([])
  })

  it('saves a file and a video under names no line of the turn body can break', async () => {
    const { server, cdn, dir } = await harness()
    server.queueCdnDownload('file-1', encrypt(Buffer.from('draft')))
    server.queueCdnDownload('video-1', encrypt(Buffer.from('movie')))
    const prepared = await prepareWeixinMedia(
      message({
        type: 4,
        file_item: {
          file_name: '../../etc/pa[ss]wd\n.txt',
          len: '5',
          media: { encrypt_query_param: 'file-1', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    const fileLine = prepared.lines.at(-1)!
    expect(fileLine).not.toContain('\n')
    const name = basename(savedPath(fileLine))
    expect(name.startsWith('.')).toBe(false)
    expect(name).not.toContain('/')
    expect(name).not.toContain('[')
    expect(readFileSync(savedPath(fileLine), 'utf8')).toBe('draft')
    const video = await prepareWeixinMedia(
      message({
        type: 5,
        video_item: {
          video_size: 5,
          media: { encrypt_query_param: 'video-1', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(video.lines.at(-1)).toMatch(
      /^\[file: weixin-video-501-0\.mp4 \(5 bytes\), saved at .+\]$/
    )
    const videoPath = savedPath(video.lines.at(-1))
    expect(videoPath.startsWith(dir)).toBe(true)
    expect(readFileSync(videoPath, 'utf8')).toBe('movie')
  })

  it('reads only the first four attachments, and hands the saved image to the turn', async () => {
    const { server, cdn } = await harness()
    for (const param of ['a', 'b', 'c', 'd', 'e']) {
      server.queueCdnDownload(param, encrypt(PNG))
    }
    const item = (param: string): WeixinMessageItem =>
      image({ media: { encrypt_query_param: param, aes_key: KEY.toString('base64') } })
    const prepared = await prepareWeixinMedia(
      message(item('a'), { item_list: ['a', 'b', 'c', 'd', 'e'].map(item) }),
      cdn
    )
    expect(prepared.lines).toHaveLength(4)
    expect(prepared.notices).toEqual([WEIXIN_MEDIA_NOTICES.count])
    expect(server.cdnReads()).toHaveLength(4)
    const store = attachments.getAgentSessionAttachmentStore()!
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: 'bot-scout',
      conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
      asker: {
        userId: 'wxid_owner',
        role: 'owner',
        place: { kind: 'direct_message', id: 'WeChat' },
        text: prepared.lines.join('\n'),
        context: []
      },
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(4)
    expect(images.every((path) => path.startsWith(store.rootDir))).toBe(true)
    expect(readFileSync(images[0]!).equals(PNG)).toBe(true)
  })
})
