import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findInProjectVendorLinks } from './composer-path-package-links'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-vendor-links-')))
  roots.push(root)
  return root
}

describe('findInProjectVendorLinks', () => {
  it('returns only vendor packages that link back into the project', async () => {
    const outside = scratch()
    const project = scratch()
    mkdirSync(join(project, 'packages', 'invoicer'), { recursive: true })
    mkdirSync(join(project, 'vendor', 'acme'), { recursive: true })
    mkdirSync(join(project, 'vendor', 'laravel', 'framework'), { recursive: true })
    mkdirSync(join(project, 'vendor', 'shared'), { recursive: true })
    // Why: junction is what Composer creates on Windows and is ignored elsewhere.
    symlinkSync(
      join(project, 'packages', 'invoicer'),
      join(project, 'vendor', 'acme', 'invoicer'),
      'junction'
    )
    symlinkSync(outside, join(project, 'vendor', 'shared', 'lib'), 'junction')

    expect(await findInProjectVendorLinks(project)).toEqual(['vendor/acme/invoicer'])
  })

  it('returns nothing without a vendor folder', async () => {
    expect(await findInProjectVendorLinks(scratch())).toEqual([])
  })
})
