import { afterEach, describe, expect, it } from 'vitest'

import { comparableLocalPath } from './comparable-local-path'

const NFC_PATH = `/Users/dev/${'café'.normalize('NFC')}`
const NFD_PATH = `/Users/dev/${'café'.normalize('NFD')}`
const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

afterEach(() => {
  stubPlatform(originalPlatform)
})

describe('comparableLocalPath across Unicode spellings', () => {
  it('folds NFC and NFD on macOS only, and keeps Windows case folding', () => {
    expect(NFC_PATH).not.toBe(NFD_PATH)
    stubPlatform('darwin')
    expect(comparableLocalPath(NFD_PATH)).toBe(comparableLocalPath(NFC_PATH))
    stubPlatform('linux')
    expect(comparableLocalPath(NFD_PATH)).not.toBe(comparableLocalPath(NFC_PATH))
    stubPlatform('win32')
    expect(comparableLocalPath(NFD_PATH)).not.toBe(comparableLocalPath(NFC_PATH))
    expect(comparableLocalPath('/Users/Dev/Repo')).toBe(comparableLocalPath('/users/dev/repo'))
  })
})
