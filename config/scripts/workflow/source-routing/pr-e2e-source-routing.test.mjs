import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  OLD_RELEASE_E2E_SPECS,
  PR_E2E_SOURCE_ROUTES,
  needsLayoutCacheOracleForPrE2e,
  needsOldReleaseForPrE2e,
  needsOrcadForPrE2e,
  selectPrE2eSpecs
} from './pr-e2e-source-routing.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

describe('pr-e2e-source-routing', () => {
  it('routes every layout-owner spec and every old-release spec, and names only tracked specs', () => {
    const routedSpecs = new Set(PR_E2E_SOURCE_ROUTES.flatMap((route) => route.specs))
    for (const spec of routedSpecs) {
      expect(existsSync(resolve(REPO_ROOT, spec)), `missing routed spec ${spec}`).toBe(true)
    }

    const layoutSpecs = readdirSync(resolve(REPO_ROOT, 'tests/layout-owner-e2e'))
      .filter((name) => name.endsWith('.spec.ts'))
      .map((name) => `tests/layout-owner-e2e/${name}`)
      .sort()
    for (const spec of layoutSpecs) {
      expect(routedSpecs.has(spec), `unrouted layout-owner spec ${spec}`).toBe(true)
    }
    for (const spec of OLD_RELEASE_E2E_SPECS) {
      expect(routedSpecs.has(spec), `unrouted old-release spec ${spec}`).toBe(true)
    }
  })

  it('routes downgrade-alternation and old-release checks on profile-state schema persistence', () => {
    const schema = 'src/main/persistence/profile-state/database/profile-state-database-schema.ts'
    expect(existsSync(resolve(REPO_ROOT, schema))).toBe(true)
    const specs = selectPrE2eSpecs([schema])
    expect(specs).toContain('tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts')
    expect(specs).toContain(
      'tests/layout-owner-e2e/layout-compat-serve-restart-keeps-at-at-terminals.spec.ts'
    )
    expect(needsOldReleaseForPrE2e([schema])).toBe(true)
  })

  it('keeps pure pty changes off workspace-layout-oracle, old-release, and orcad', () => {
    const changed = ['src/main/pty/shell-startup/build-mode-env.ts']
    expect(existsSync(resolve(REPO_ROOT, changed[0]))).toBe(true)
    expect(selectPrE2eSpecs(changed)).toEqual([
      'tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'
    ])
    expect(needsOldReleaseForPrE2e(changed)).toBe(false)
    expect(needsOrcadForPrE2e(changed)).toBe(false)
    expect(needsLayoutCacheOracleForPrE2e(changed)).toBe(true)
  })
})
