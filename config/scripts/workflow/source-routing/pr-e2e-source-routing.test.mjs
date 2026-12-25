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

  it('routes downgrade-alternation and serve-restart without orcad or oracle on profile-state schema persistence', () => {
    const schema = 'src/main/persistence/profile-state/database/profile-state-database-schema.ts'
    expect(existsSync(resolve(REPO_ROOT, schema))).toBe(true)
    expect(selectPrE2eSpecs([schema])).toEqual([
      'tests/layout-owner-e2e/layout-compat-serve-restart-keeps-at-at-terminals.spec.ts',
      'tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts'
    ])
    expect(needsOldReleaseForPrE2e([schema])).toBe(true)
    expect(needsOrcadForPrE2e([schema])).toBe(false)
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

  it.each([
    'src/main/providers/pty/local-provider-rebound.ts',
    'src/renderer/src/lib/terminal/input/terminal-pty-input-transaction.ts',
    'src/renderer/src/lib/text-input/ime/terminal-ime-input-context-refresh.ts',
    'src/renderer/src/store/terminals/pty/legacy-relay-bridge-panes.ts'
  ])('routes %s with the terminal pane it serves', (file) => {
    expect(existsSync(resolve(REPO_ROOT, file))).toBe(true)
    expect(selectPrE2eSpecs([file])).toEqual([
      'tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'
    ])
  })

  it('excludes unit-only test fixtures and tests from every E2E route', () => {
    const unitOnly = [
      'src/renderer/src/runtime/workspace-layout/frames/switchon-one-commit.test-fixture.ts',
      'src/shared/workspace-layout/persistence/workspace-layout-profile.test-fixture.ts',
      'src/shared/workspace-layout/wire-samples/wire-sample-scenario.test-fixture.ts',
      'src/main/runtime/window-ownership/window-ownership.test.ts',
      'src/main/persistence/terminal-topology/testing/terminal-leaf-move-fixture.ts'
    ]
    for (const file of unitOnly) {
      expect(existsSync(resolve(REPO_ROOT, file)), `missing fixture ${file}`).toBe(true)
      expect(selectPrE2eSpecs([file]), `unit-only file ${file} selected E2E specs`).toEqual([])
      expect(needsOrcadForPrE2e([file])).toBe(false)
      expect(needsOldReleaseForPrE2e([file])).toBe(false)
      expect(needsLayoutCacheOracleForPrE2e([file])).toBe(false)
    }
  })

  it('routes local window-ownership, RPC boundaries, and golden helpers only to golden-multi-window', () => {
    const ownershipPaths = [
      'src/main/runtime/window-ownership/window-ownership.ts',
      'src/main/runtime/rpc/methods/window-ownership/window-ownership.ts',
      'src/shared/rpc-contract/window-ownership/window-ownership-params.ts',
      'tests/e2e/golden-journeys/multi-window/multi-window-golden-assertions.ts'
    ]
    for (const file of ownershipPaths) {
      expect(existsSync(resolve(REPO_ROOT, file)), `missing ownership file ${file}`).toBe(true)
      expect(selectPrE2eSpecs([file])).toEqual([
        'tests/e2e/golden-journeys/golden-multi-window.spec.ts'
      ])
      expect(needsOrcadForPrE2e([file])).toBe(false)
      expect(needsOldReleaseForPrE2e([file])).toBe(false)
    }
  })

  it('separates oracle, remote-server, and old-client routes instead of fanning out the full matrix', () => {
    expect(
      selectPrE2eSpecs([
        'src/renderer/src/runtime/workspace-layout/frames/workspace-layout-frame-sync.ts'
      ])
    ).toEqual(['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'])
    expect(
      selectPrE2eSpecs(['src/main/runtime/workspace-layout/remote-server-layout-client.ts'])
    ).toEqual([
      'tests/layout-owner-e2e/layout-compat-new-desktop-on-old-server.spec.ts',
      'tests/layout-owner-e2e/paired-new-desktop-on-released-server.spec.ts',
      'tests/layout-owner-e2e/paired-server-cold-reboot-dead-ptys.spec.ts',
      'tests/layout-owner-e2e/paired-server-upgrade-handover.spec.ts'
    ])
    expect(
      selectPrE2eSpecs([
        'src/shared/workspace-layout/old-client/old-client-session-tabs-projection.ts'
      ])
    ).toEqual([
      'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts'
    ])
    expect(
      selectPrE2eSpecs(['src/main/runtime/session-lifecycle/close/close-mobile-session-tab.ts'])
    ).toEqual([
      'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts',
      'tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'
    ])
    expect(
      selectPrE2eSpecs([
        'src/renderer/src/runtime/workspace-layout/sleep-records/sleeping-records-to-layout-owner.ts'
      ])
    ).toEqual(['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'])
    expect(
      selectPrE2eSpecs(['src/shared/workspace-layout/published-layout/server-layout-ids.ts'])
    ).toEqual([
      'tests/layout-owner-e2e/layout-compat-new-desktop-on-old-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts',
      'tests/layout-owner-e2e/paired-new-desktop-on-released-server.spec.ts',
      'tests/layout-owner-e2e/paired-server-cold-reboot-dead-ptys.spec.ts',
      'tests/layout-owner-e2e/paired-server-upgrade-handover.spec.ts'
    ])
    expect(
      selectPrE2eSpecs([
        'src/main/runtime/session-tabs/chat/structured-session-tab-publication.ts',
        'src/renderer/src/store/slices/tabs/tab-pin-actions.ts'
      ])
    ).toEqual([])
  })

  it('routes paired new-desktop-on-released-server only on paired client, wire, server-layout ids, and session protocol changes', () => {
    const spec = 'tests/layout-owner-e2e/paired-new-desktop-on-released-server.spec.ts'
    const guardedPaths = [
      'src/main/bots/shared-with-me/runtime-environment-shared-hosts.ts',
      'src/main/runtime/client/runtime-client-state.ts',
      'src/renderer/src/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-move.ts',
      'src/shared/workspace-layout/published-layout/server-layout-ids.ts',
      'src/shared/remote-runtime/session-graph/runtime-session-contracts.ts',
      'src/shared/remote-runtime/remote-runtime-pty-id.ts',
      'src/shared/remote-runtime/control/remote-runtime-shared-control-reconnect.ts',
      'src/shared/remote-runtime/control/remote-runtime-shared-control-frame-dispatch.ts'
    ]
    for (const file of guardedPaths) {
      expect(existsSync(resolve(REPO_ROOT, file)), `missing guarded path ${file}`).toBe(true)
      expect(selectPrE2eSpecs([file])).toContain(spec)
      expect(needsOldReleaseForPrE2e([file])).toBe(true)
    }

    // Remote-client and shared-control reconnect changes run this focused spec without paying the orcad build.
    const focusedOnly = [
      'src/main/runtime/client/runtime-client-state.ts',
      'src/shared/remote-runtime/control/remote-runtime-shared-control-reconnect.ts',
      'src/shared/remote-runtime/control/remote-runtime-shared-control-frame-dispatch.ts'
    ]
    for (const file of focusedOnly) {
      expect(selectPrE2eSpecs([file])).toEqual([spec])
      expect(needsOrcadForPrE2e([file])).toBe(false)
    }

    // Unrelated client settings, managed-orcad, and non-paired changes do not trigger this spec.
    const unrelated = [
      'src/main/runtime/client/settings/runtime-client-source-control-ai-projection.ts',
      'src/main/ipc/runtime-environments/managed-orcad/managed-orcad-actions.ts',
      'src/shared/keybindings/definitions-core-4.ts'
    ]
    for (const file of unrelated) {
      expect(existsSync(resolve(REPO_ROOT, file)), `missing unrelated path ${file}`).toBe(true)
      expect(selectPrE2eSpecs([file]), `${file} should not trigger E2E`).toEqual([])
      expect(needsOldReleaseForPrE2e([file])).toBe(false)
    }
  })
})
