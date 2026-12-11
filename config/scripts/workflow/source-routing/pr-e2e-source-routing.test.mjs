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

  it.each([
    'src/shared/workspace-layout/persistence/workspace-layout-save.ts',
    'src/main/persistence/workspace-session.ts',
    'src/main/persistence/profile-state/backup/profile-state-pre-migration-backup.ts',
    'src/main/runtime/workspace-layout/main-workspace-layout.ts',
    'src/renderer/src/store/workspace-layout/workspace-layout-store.ts'
  ])(
    'routes downgrade-alternation and serve-restart-keeps-@@-terminals when %s changes',
    (file) => {
      const specs = selectPrE2eSpecs([file])
      expect(specs).toContain('tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts')
      expect(specs).toContain(
        'tests/layout-owner-e2e/layout-compat-serve-restart-keeps-at-at-terminals.spec.ts'
      )
      expect(needsOldReleaseForPrE2e([file])).toBe(true)
      expect(needsLayoutCacheOracleForPrE2e([file])).toBe(true)
    }
  )

  it.each([
    'src/main/runtime/terminal/surface/main-terminal-surfaces.ts',
    'src/main/pty/shell-startup/build-mode-env.ts',
    'src/main/ipc/pty/pane/fresh-pane-binding.ts',
    'src/renderer/src/components/terminal-pane/pty-connection/pane-transport-options.ts',
    'src/renderer/src/components/terminal-pane/pty-transport/ipc/pty-transport.ts',
    'src/renderer/src/components/terminal-pane/input/terminal-input-not-sent-notice.ts',
    'src/renderer/src/store/terminals/tabs/creation/terminal-tab-main-first-create.ts'
  ])('routes local-new-terminal-first-keys when %s changes', (file) => {
    expect(selectPrE2eSpecs([file])).toContain(
      'tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'
    )
  })

  it('keeps pure pty changes off workspace-layout-oracle, old-release, and orcad', () => {
    const changed = ['src/main/pty/shell-startup/build-mode-env.ts']
    expect(selectPrE2eSpecs(changed)).toEqual([
      'tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'
    ])
    expect(needsOldReleaseForPrE2e(changed)).toBe(false)
    expect(needsOrcadForPrE2e(changed)).toBe(false)
    expect(needsLayoutCacheOracleForPrE2e(changed)).toBe(true)
  })

  it.each([
    'src/shared/workspace-layout/workspace-layout-commands.ts',
    'src/main/persistence/terminal-topology/terminal-topology.ts',
    'src/main/runtime/workspace-layout/main-workspace-layout.ts',
    'src/main/runtime/session-tabs/layout/main-layout-renames.ts',
    'src/renderer/src/store/workspace-layout/workspace-layout-store.ts',
    'src/renderer/src/store/slices/tabs/tabs-slice.ts',
    'tests/layout-owner-e2e/workspace-layout-oracle-known-on-main.ts'
  ])('routes workspace-layout-oracle when %s changes', (file) => {
    expect(selectPrE2eSpecs([file])).toContain(
      'tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'
    )
  })

  it.each([
    'src/main/pty/shell-startup/build-mode-env.ts',
    'src/renderer/src/components/sidebar/Sidebar.tsx',
    'src/shared/workspace-layout/workspace-layout-commands.test.ts',
    'src/main/ipc/runtime-environments/runtime-environments.ts'
  ])('does not route workspace-layout-oracle when %s changes', (file) => {
    expect(selectPrE2eSpecs([file])).not.toContain(
      'tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'
    )
  })

  it('requires orcad only for old-desktop and old-phone compat specs', () => {
    expect(
      needsOrcadForPrE2e(['tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts'])
    ).toBe(true)
    expect(
      needsOrcadForPrE2e(['tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts'])
    ).toBe(true)
    expect(needsOrcadForPrE2e(['tests/layout-owner-e2e/ssh-orcad-terminal-journeys.spec.ts'])).toBe(
      false
    )
    expect(needsOrcadForPrE2e(['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'])).toBe(
      false
    )
    expect(
      needsOldReleaseForPrE2e(['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'])
    ).toBe(false)
  })
})
