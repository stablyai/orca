import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  classifyChromiumProfileExtensions,
  isSafeRelativeSubpath
} from './browser-extensions-discovery'

describe('classifyChromiumProfileExtensions', () => {
  it('only offers enabled Web Store extensions from a user-selected folder', async () => {
    const manifest = { manifest_version: 3, name: 'Example' }
    const store = { ...manifest, update_url: 'https://clients2.google.com/service/update2/crx' }
    const extensions = await classifyChromiumProfileExtensions({
      aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { manifest },
      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: { manifest: store, from_webstore: false },
      cccccccccccccccccccccccccccccccc: { manifest: store, disable_reasons: [1] },
      dddddddddddddddddddddddddddddddd: { manifest: store, location: 4 },
      eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee: { manifest: { ...store, manifest_version: 2 } },
      ffffffffffffffffffffffffffffffff: { manifest, from_webstore: true },
      gggggggggggggggggggggggggggggggg: { manifest: store },
      hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh: {
        manifest: { ...manifest, update_url: 'https://clients2.google.com.example.org' },
        from_webstore: true
      }
    })
    expect(extensions.filter((item) => item.kind === 'installable').map((item) => item.id)).toEqual(
      ['ffffffffffffffffffffffffffffffff', 'gggggggggggggggggggggggggggggggg']
    )
  })

  it('rejects path traversal and absolute candidates in isSafeRelativeSubpath', () => {
    const root = join(tmpdir(), 'profile', 'Extensions')
    expect(isSafeRelativeSubpath(root, '..')).toBeNull()
    expect(isSafeRelativeSubpath(root, '../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'a/../../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, join(tmpdir(), 'outside'))).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext\0/1.0')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext/1.0_0')).toBe(join(root, 'ext', '1.0_0'))
    expect(isSafeRelativeSubpath(root, '..extra')).toBe(join(root, '..extra'))
    expect(isSafeRelativeSubpath(root, '..local/1.0_0')).toBe(join(root, '..local', '1.0_0'))
  })
})
