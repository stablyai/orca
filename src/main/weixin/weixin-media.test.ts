import { createCipheriv } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import type { WeixinCdnMediaRef, WeixinMessage, WeixinMessageItem } from './weixin-api-types'
import {
  MAX_INBOUND_FILE_BYTES,
  WEIXIN_MEDIA_NOTICES,
  prepareWeixinMedia,
  weixinPrompt
} from './weixin-media'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64'
)
const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
/** base64 of the 32 hex characters, the encoding the senders use for files, voice and video. */
const KEY_AS_BASE64_HEX = Buffer.from(KEY.toString('hex'), 'ascii').toString('base64')
const MIB = 1024 * 1024
const CONVERSATION = 'weixin:ilink-1:wxid_owner'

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
  const cdn = {
    cdnBaseUrl: `${base}/c2c`,
    allowLoopbackCdn: true,
    conversation: CONVERSATION
  }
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
    const line = prepared.saved.join('\n')
    expect(line).toMatch(/^\[image: weixin-image-501-0\.png \(\d+ bytes\), saved at .+\]$/)
    const path = savedPath(prepared.saved.at(-1))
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
    expect(readFileSync(savedPath(fromHex.saved.at(-1))).equals(PNG)).toBe(true)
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
    expect(readFileSync(savedPath(fromBase64Hex.saved.at(-1))).equals(PNG)).toBe(true)
  })

  it('takes an image without any key as plaintext, and skips one over the per-file cap', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('plain-image', PNG)
    const plain = await prepareWeixinMedia(
      message(image({ media: { encrypt_query_param: 'plain-image' } })),
      cdn
    )
    expect(plain.notices).toEqual([])
    expect(readFileSync(savedPath(plain.saved.at(-1))).equals(PNG)).toBe(true)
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
    expect(oversized.saved).toEqual([])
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
    expect(prepared.saved).toHaveLength(2)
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
    expect(unstoreable.saved).toEqual([])
    expect(unstoreable.notices).toEqual([WEIXIN_MEDIA_NOTICES.storage])
  })

  it('keeps a missing reference readable, and never fetches a URL that is not an official host', async () => {
    const { server, cdn } = await harness()
    const missing = await prepareWeixinMedia(message(image({})), cdn)
    expect(missing.notices).toEqual([WEIXIN_MEDIA_NOTICES.noRef])
    expect(missing.saved).toEqual([])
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
    expect(transcribed.content).toEqual(['[voice message, transcript from WeChat]', '把构建跑一遍'])
    expect(transcribed.saved).toEqual([])
    expect(transcribed.notices).toEqual([])
    expect(server.cdnReads()).toEqual([])
    const silent = await prepareWeixinMedia(
      message({ type: 3, voice_item: { media: { encrypt_query_param: 'voice' } } }),
      cdn
    )
    expect(silent.saved).toEqual([])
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
    const fileLine = prepared.saved.at(-1)!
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
    expect(video.saved.at(-1)).toMatch(
      /^\[file: weixin-video-501-0\.mp4 \(5 bytes\), saved at .+\]$/
    )
    const videoPath = savedPath(video.saved.at(-1))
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
    expect(prepared.saved).toHaveLength(4)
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
        text: prepared.saved.join('\n'),
        context: []
      },
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(4)
    expect(images.every((path) => path.startsWith(store.rootDir))).toBe(true)
    expect(readFileSync(images[0]!).equals(PNG)).toBe(true)
  })

  it('keeps every saved-at line at the very end, after an image that a later voice follows', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('img-mixed', encrypt(PNG))
    const prepared = await prepareWeixinMedia(
      message(
        image({ media: { encrypt_query_param: 'img-mixed', aes_key: KEY.toString('base64') } }),
        {
          item_list: [
            image({ media: { encrypt_query_param: 'img-mixed', aes_key: KEY.toString('base64') } }),
            { type: 3, voice_item: { text: 'and this is what I said' } }
          ]
        }
      ),
      cdn
    )
    expect(prepared.saved).toHaveLength(1)
    expect(prepared.content).toEqual([
      '[voice message, transcript from WeChat]',
      'and this is what I said'
    ])
    const prompt = weixinPrompt('look', prepared)
    const lines = prompt.split('\n')
    expect(lines[0]).toBe('look')
    // The saved line is the last block, so the turn's own list reader still finds it.
    expect(lines.at(-1)).toMatch(/^\[image: weixin-image-501-0\.png \(\d+ bytes\), saved at .+\]$/)
    expect(lines.slice(-2, -1)).toEqual([''])
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: 'bot-scout',
      conversation: { source: 'weixin', externalId: CONVERSATION },
      asker: {
        userId: 'wxid_owner',
        role: 'owner',
        place: { kind: 'direct_message', id: 'WeChat' },
        text: prompt,
        context: []
      },
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(1)
    expect(readFileSync(images[0]!).equals(PNG)).toBe(true)
  })

  it('refuses a CDN redirect instead of following it', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('moved', encrypt(PNG), {
      status: 302,
      location: 'https://example.test/payload'
    })
    const prepared = await prepareWeixinMedia(
      message(image({ media: { encrypt_query_param: 'moved', aes_key: KEY.toString('base64') } })),
      cdn
    )
    expect(prepared.saved).toEqual([])
    expect(prepared.notices).toEqual([WEIXIN_MEDIA_NOTICES.undownloadable])
    // Nothing was fetched from where the redirect pointed.
    expect(server.cdnReads().map((read) => read.param)).toEqual(['moved'])
  })

  // The body is larger than the cap it declares, so this case really moves 20 MiB through the CDN.
  it('bounds the download by the cap, not by the size the sender declared', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('liar', Buffer.alloc(MAX_INBOUND_FILE_BYTES + 32, 4))
    const prepared = await prepareWeixinMedia(
      message({
        type: 4,
        file_item: {
          file_name: 'small-really.bin',
          len: '1024',
          media: { encrypt_query_param: 'liar', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(prepared.saved).toEqual([])
    expect(prepared.notices).toEqual([WEIXIN_MEDIA_NOTICES.oversize])
    // Same bound when the wire declares nothing at all.
    server.queueCdnDownload('undeclared', Buffer.alloc(MAX_INBOUND_FILE_BYTES + 32, 4))
    const undeclared = await prepareWeixinMedia(
      message({
        type: 5,
        video_item: {
          media: { encrypt_query_param: 'undeclared', aes_key: KEY_AS_BASE64_HEX }
        }
      }),
      cdn
    )
    expect(undeclared.saved).toEqual([])
    expect(undeclared.notices).toEqual([WEIXIN_MEDIA_NOTICES.oversize])
  }, 30_000)

  it('falls back to the URL built from the base when full_url is not an official host', async () => {
    const { server, cdn } = await harness()
    const ciphertext = encrypt(PNG)
    server.queueCdnDownload('fallback', ciphertext)
    const prepared = await prepareWeixinMedia(
      message(
        image({
          media: {
            encrypt_query_param: 'fallback',
            full_url: 'https://evil.example.test/c2c/download?encrypted_query_param=fallback',
            aes_key: KEY.toString('base64')
          }
        })
      ),
      cdn
    )
    expect(prepared.notices).toEqual([])
    expect(server.cdnReads()).toEqual([{ path: '/c2c/download', param: 'fallback' }])
    expect(readFileSync(savedPath(prepared.saved.at(-1))).equals(PNG)).toBe(true)
  })

  it('falls back to media.aes_key when image_item.aeskey is a dirty value', async () => {
    const { server, cdn } = await harness()
    server.queueCdnDownload('dirty-key', encrypt(PNG))
    const prepared = await prepareWeixinMedia(
      message(
        image({
          aeskey: 'not-a-key',
          media: {
            encrypt_query_param: 'dirty-key',
            aes_key: KEY.toString('base64')
          }
        })
      ),
      cdn
    )
    expect(prepared.notices).toEqual([])
    expect(readFileSync(savedPath(prepared.saved.at(-1))).equals(PNG)).toBe(true)
  })

  it('reads a non-string key or query param as absent, and says so when that leaves nothing', async () => {
    const { server, cdn } = await harness()
    // A dirty hex key on the image falls through to the good media key, so the image still arrives.
    server.queueCdnDownload('numeric-aeskey', encrypt(PNG))
    const fromMediaKey = await prepareWeixinMedia(
      message(
        image({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a number where the wire says string is the case under test
          aeskey: 123 as unknown as string,
          media: { encrypt_query_param: 'numeric-aeskey', aes_key: KEY.toString('base64') }
        })
      ),
      cdn
    )
    expect(fromMediaKey.notices).toEqual([])
    expect(readFileSync(savedPath(fromMediaKey.saved.at(-1))).equals(PNG)).toBe(true)
    // A file whose only key is a number is reported, not thrown over, and never fetched.
    const numericKey = await prepareWeixinMedia(
      message({
        type: 4,
        file_item: {
          file_name: 'numbers.bin',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a number where the wire says string is the case under test
          media: { encrypt_query_param: 'numeric-key', aes_key: 123 as unknown as string }
        }
      }),
      cdn
    )
    expect(numericKey.saved).toEqual([])
    expect(numericKey.notices).toEqual([WEIXIN_MEDIA_NOTICES.noKey])
    // A numeric query param with no URL to fall back on is a missing reference, not a crash.
    const numericParam = await prepareWeixinMedia(
      message(
        image({
          media: {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a number where the wire says string is the case under test
            encrypt_query_param: 123 as unknown as string,
            aes_key: KEY.toString('base64')
          }
        })
      ),
      cdn
    )
    expect(numericParam.saved).toEqual([])
    expect(numericParam.notices).toEqual([WEIXIN_MEDIA_NOTICES.noRef])
    expect(server.cdnReads().map((read) => read.param)).toEqual(['numeric-aeskey'])
  })

  it('counts an item whose shape cannot be read and says so, without guessing at it', async () => {
    const { server, cdn } = await harness()
    const prepared = await prepareWeixinMedia(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a malformed item is the case under test
      message(null as unknown as WeixinMessageItem, {
        item_list: [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a shape the parser must reject is the case under test
          { type: 2, image_item: 'not an object' } as unknown as WeixinMessageItem,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a wrong-typed discriminant is the case under test
          { type: '2' } as unknown as WeixinMessageItem,
          { type: 1, text_item: { text: 'hello' } }
        ]
      }),
      cdn
    )
    expect(prepared.rejected).toBe(2)
    expect(prepared.notices).toEqual([WEIXIN_MEDIA_NOTICES.malformed])
    expect(prepared.saved).toEqual([])
    expect(server.cdnReads()).toEqual([])
  })
})
