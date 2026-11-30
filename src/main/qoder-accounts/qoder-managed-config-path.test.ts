import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { QoderManagedConfigPath } from './qoder-managed-config-path'

describe('QoderManagedConfigPath', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('creates, validates, and removes only owned UUID directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'qoder-accounts-test-'))
    roots.push(root)
    const paths = new QoderManagedConfigPath(root)
    const id = '11111111-2222-3333-4444-555555555555'

    const dir = paths.createForAccount(id)
    expect(existsSync(dir)).toBe(true)
    expect(paths.assertOwned(dir, id)).toBe(dir)

    paths.safeRemove(dir, id)
    expect(existsSync(dir)).toBe(false)
  })

  it('rejects non-UUID ids, traversal paths, and symlinks', () => {
    const root = mkdtempSync(join(tmpdir(), 'qoder-accounts-test-'))
    const outside = mkdtempSync(join(tmpdir(), 'qoder-outside-'))
    roots.push(root, outside)
    const paths = new QoderManagedConfigPath(root)
    const id = '11111111-2222-3333-4444-555555555555'

    expect(() => paths.createForAccount('../escape')).toThrow()
    expect(() => paths.assertOwned(join(outside, id), id)).toThrow()

    mkdirSync(root, { recursive: true })
    const link = join(root, id)
    symlinkSync(outside, link)
    expect(() => paths.assertOwned(link, id)).toThrow()
  })
})
