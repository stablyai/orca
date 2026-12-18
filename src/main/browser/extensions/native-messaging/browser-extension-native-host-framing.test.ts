import { expect, it } from 'vitest'
import {
  createNativeHostMessageReader,
  encodeNativeHostMessage,
  HEADER_BYTES
} from './browser-extension-native-host-framing'

it('accepts a literal replacement character but stops on malformed UTF-8 in a JSON string', () => {
  const json = '"\uFFFD"'
  const valid = encodeNativeHostMessage(json)
  const invalid = Buffer.from(valid)
  invalid[HEADER_BYTES + 1] = 0xff
  const messages: string[] = []
  const errors: string[] = []
  const reader = createNativeHostMessageReader(
    (message) => messages.push(message),
    (error) => errors.push(error)
  )
  expect(reader.push(Buffer.concat([valid, invalid, valid]))).toBe(false)
  expect(reader.push(valid)).toBe(false)
  expect(messages).toEqual([json])
  expect(errors).toHaveLength(1)
})
