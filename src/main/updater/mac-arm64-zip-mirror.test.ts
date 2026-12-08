import { describe, expect, it } from 'vitest'
import { getMacArm64ZipMirror } from './mac-arm64-zip-mirror'

const feed = 'https://github.com/stablyai/orca/releases/download/v1.2.3'
const filename = 'Orca-1.2.3-arm64-mac.zip'
const mirror = 'https://mirror.example.com'
const sha512 = `${'A'.repeat(86)}==`
const zip = {
  url: new URL(`${feed}/${filename}`),
  info: { url: filename, size: 64000, sha512 }
}

describe('macOS ARM64 ZIP mirror', () => {
  it('routes the pinned and selected asset without changing its official descriptor', () => {
    const resolve = getMacArm64ZipMirror(feed, `${mirror}/`, 'darwin')

    expect(resolve?.(zip, '1.2.3')?.href).toBe(
      'https://mirror.example.com/stablyai/orca/releases/download/v1.2.3/Orca-1.2.3-arm64-mac.zip'
    )
    expect(zip.url.href).toBe(`${feed}/${filename}`)
    expect(zip.info).toEqual({ url: filename, size: 64000, sha512 })
  })

  it.each([
    '',
    'http://mirror.example.com',
    'https://user@mirror.example.com',
    'https://mirror.example.com/path',
    'https://mirror.example.com/foo/..',
    'https://mirror.example.com/%2e',
    'https://mirror.example.com/?',
    'https://mirror.example.com/#',
    'https://mirror.example.com\\',
    'https://mirror.example.com\n',
    'https://mirror.example.com:99999'
  ])('keeps the official URL for an invalid or unset origin (%j)', (origin) => {
    expect(getMacArm64ZipMirror(feed, origin, 'darwin')).toBeUndefined()
  })

  it('requires a pinned official feed on macOS', () => {
    for (const url of [
      'https://github.com/stablyai/orca/releases/latest/download',
      'https://github.com/other/orca/releases/download/v1.2.3',
      'https://github.com/stablyai/orca/releases/download/v1.2.3%2F..',
      'http://127.0.0.1:12345/local/'
    ]) {
      expect(getMacArm64ZipMirror(url, mirror, 'darwin')).toBeUndefined()
    }
    expect(getMacArm64ZipMirror(feed, mirror, 'linux')).toBeUndefined()
    expect(getMacArm64ZipMirror(feed, mirror, 'win32')).toBeUndefined()
  })

  it('keeps other assets, versions and incomplete metadata on the official URL', () => {
    const resolve = getMacArm64ZipMirror(feed, mirror, 'darwin')
    expect(resolve).toBeDefined()
    for (const file of [
      { url: new URL(`${feed}/Orca-1.2.3-mac.zip`), info: zip.info },
      { url: new URL(`${feed}/orca-macos-arm64.dmg`), info: zip.info },
      { url: new URL(`${feed}/${filename}?foo=1`), info: zip.info },
      { ...zip, info: { ...zip.info, url: `./${filename}` } },
      { ...zip, info: { ...zip.info, size: 0 } },
      { ...zip, info: { ...zip.info, sha512: 'not-a-checksum' } }
    ]) {
      expect(resolve?.(file, '1.2.3')).toBeUndefined()
    }
    expect(resolve?.(zip, '1.2.4')).toBeUndefined()
  })
})
