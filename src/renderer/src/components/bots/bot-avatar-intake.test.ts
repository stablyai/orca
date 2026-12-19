import { describe, expect, it } from 'vitest'
import { isBotAvatarImage, MAX_BOT_AVATAR_BYTES } from '../../../../shared/bot-avatar'
import { unchangedBotAvatarPng } from './bot-avatar-intake'

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function concat(...parts: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

function chunk(type: string, data = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(12 + data.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, data.length)
  for (let index = 0; index < 4; index += 1) {
    bytes[4 + index] = type.charCodeAt(index)
  }
  bytes.set(data, 8)
  return bytes
}

function ihdr(side: number): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, side)
  view.setUint32(4, side)
  data[8] = 8
  data[9] = 6
  return chunk('IHDR', data)
}

function stillPng(side: number): Uint8Array<ArrayBuffer> {
  return concat(PNG_SIGNATURE, ihdr(side), chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND'))
}

function animatedPng(side = 512): Uint8Array<ArrayBuffer> {
  return concat(
    PNG_SIGNATURE,
    ihdr(side),
    chunk('acTL', new Uint8Array(8)),
    chunk('fcTL', new Uint8Array(26)),
    chunk('IDAT', Uint8Array.of(1, 2, 3)),
    chunk('fcTL', new Uint8Array(26)),
    chunk('fdAT', Uint8Array.of(4, 5, 6)),
    chunk('IEND')
  )
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

describe('an animated bot picture', () => {
  it('is kept byte for byte instead of being flattened to one frame', () => {
    const apng = animatedPng()

    const kept = unchangedBotAvatarPng(apng)

    expect(isBotAvatarImage(apng)).toBe(true)
    expect(kept).not.toBeNull()
    expect(bytesOf(kept ?? '')).toEqual(apng)
  })
})

describe('a bot picture that still needs drawing', () => {
  it('is a 300 px PNG', () => {
    expect(unchangedBotAvatarPng(stillPng(300))).toBeNull()
  })

  it('is a JPEG', () => {
    expect(unchangedBotAvatarPng(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBeNull()
  })

  it('is a PNG over the upload byte limit', () => {
    const oversized = concat(stillPng(512), chunk('tEXt', new Uint8Array(MAX_BOT_AVATAR_BYTES)))
    expect(unchangedBotAvatarPng(oversized)).toBeNull()
  })
})
