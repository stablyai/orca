import { describe, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { decodeTextWithByteOrderMark } from '../../../shared/text/byte-order-mark'
import { diskSignatureOfUtf16Text } from './utf16-disk-signature'

/** The BOM first, as PowerShell writes it. */
const utf16le = (text: string): Buffer => Buffer.from(`﻿${text}`, 'utf16le')

const utf16be = (text: string): Buffer => {
  const bytes = utf16le(text)
  bytes.swap16()
  return bytes
}

const oneShotSignature = (bytes: Buffer): string =>
  getDiskBaselineSignature(decodeTextWithByteOrderMark(bytes)!)

describe('diskSignatureOfUtf16Text', () => {
  it.each([
    ['UTF-16LE', utf16le],
    ['UTF-16BE', utf16be]
  ])('matches the one-shot %s signature', async (_encoding, encode) => {
    const bytes = encode('flask==3.1.0\r\n中文\n')

    await expect(diskSignatureOfUtf16Text(bytes)).resolves.toBe(oneShotSignature(bytes))
  })

  it('hashes across slices without splitting a surrogate pair', async () => {
    // One code unit short of the slice boundary: the emoji's surrogate pair straddles it.
    const prefix = 'a'.repeat(512 * 1024 - 2)
    const bytes = utf16le(`${prefix}🧪tail`)

    await expect(diskSignatureOfUtf16Text(bytes)).resolves.toBe(oneShotSignature(bytes))
  })

  it('refuses bytes that are not BOM-marked UTF-16', async () => {
    await expect(diskSignatureOfUtf16Text(Buffer.from('hello'))).resolves.toBeUndefined()
    await expect(
      diskSignatureOfUtf16Text(Buffer.from('fffe000041000000', 'hex'))
    ).resolves.toBeUndefined()
  })
})
