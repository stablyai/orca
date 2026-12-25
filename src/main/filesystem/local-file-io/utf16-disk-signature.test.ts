import { expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { diskSignatureOfUtf16Text } from './utf16-disk-signature'

it('hashes across slices without splitting a surrogate pair', async () => {
  // With the BOM, the emoji's surrogate pair straddles the 1 MB slice boundary.
  const text = `${'a'.repeat(512 * 1024 - 2)}🧪tail`
  const bytes = Buffer.from(`\uFEFF${text}`, 'utf16le')
  expect(await diskSignatureOfUtf16Text(bytes)).toBe(getDiskBaselineSignature(text))
})
