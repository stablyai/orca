import { describe, expect, it } from 'vitest'
import { ALWAYS_FILES, BUILD_SCRIPTS } from './node-server-change-scope.mjs'

// esbuild has no loader for a Dockerfile; one entry without a loader makes every graph collection throw, and the
// catch then forces the full qualification matrix for every change.
describe('node server change scope', () => {
  it('feeds esbuild only JavaScript entries and keeps the Dockerfile as an always-file', () => {
    for (const entry of BUILD_SCRIPTS) {
      expect(entry).toMatch(/\.(?:mjs|cjs|ts)$/)
    }
    expect(
      ALWAYS_FILES.has('config/scripts/orcad-distribution/prebuilds/cross-riscv64.Dockerfile')
    ).toBe(true)
    expect(BUILD_SCRIPTS).not.toContain(
      'config/scripts/orcad-distribution/prebuilds/cross-riscv64.Dockerfile'
    )
  })
})
