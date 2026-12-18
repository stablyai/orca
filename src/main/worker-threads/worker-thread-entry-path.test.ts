import { describe, expect, it } from 'vitest'
import { resolveBundledBunAotWorkerPath } from './worker-thread-entry-path'

describe('resolveBundledBunAotWorkerPath', () => {
  it('resolves bundled AOT workers from the POSIX virtual root even when Bun.main is nested', () => {
    expect(
      resolveBundledBunAotWorkerPath('foreign-sqlite-reader-entry.js', {
        hasBundledWorkers: true,
        bunMain: '/$bunfs/root/config/scripts/desktop-build/topo-runtime-bun-entry.ts'
      })
    ).toBe('/$bunfs/root/src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.js')
  })

  it('resolves bundled AOT workers when Bun.main sits directly at the POSIX virtual root', () => {
    expect(
      resolveBundledBunAotWorkerPath('foreign-sqlite-reader-entry.js', {
        hasBundledWorkers: true,
        bunMain: '/$bunfs/root/topo-runtime'
      })
    ).toBe('/$bunfs/root/src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.js')
  })

  it('resolves bundled AOT workers from the Windows virtual root when Bun.main is nested', () => {
    expect(
      resolveBundledBunAotWorkerPath('foreign-sqlite-reader-entry.js', {
        hasBundledWorkers: true,
        bunMain: 'B:\\~BUN\\root\\config\\scripts\\desktop-build\\topo-runtime-bun-entry.ts'
      })
    ).toBe('B:\\~BUN\\root\\src\\main\\foreign-sqlite-readers\\foreign-sqlite-reader-entry.js')
  })

  it('resolves bundled AOT workers from extended-length Windows virtual roots', () => {
    expect(
      resolveBundledBunAotWorkerPath('foreign-sqlite-reader-entry.js', {
        hasBundledWorkers: true,
        bunMain: '\\\\?\\B:\\~BUN\\root\\config\\scripts\\desktop-build\\topo-runtime-bun-entry.ts'
      })
    ).toBe(
      '\\\\?\\B:\\~BUN\\root\\src\\main\\foreign-sqlite-readers\\foreign-sqlite-reader-entry.js'
    )
  })
})
