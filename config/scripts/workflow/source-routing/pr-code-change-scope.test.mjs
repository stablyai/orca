import { expect, it } from 'vitest'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

it.each([
  'src/main/daemon/provider-relay/provider-relay-host.ts',
  'src/main/daemon/provider-relay/provider-relay-stdout-pipe.ts',
  'src/main/daemon/provider-relay/provider-relay-windows-jobs.ts'
])('runs Windows package tests when %s changes', (file) => {
  expect(classifyPrJobs([file]).package_windows_tests).toBe(true)
})

it.each([
  'src/main/persistence/tracking-repos/worktree-identity-migration.ts',
  'src/main/persistence/tracking-repos/worktree-identity-session-migration.ts',
  'src/shared/workspace-layout/persistence/workspace-layout-save.ts',
  'src/shared/__fixtures__/layout-owner-written-session.json',
  'src/shared/workspace-session/workspace-session-state-types.ts',
  'src/shared/workspace-layout/wire-samples/wire-sample-scenario.test-fixture.ts',
  'src/shared/workspace-layout/commands/workspace-layout-command.test-fixture.ts',
  'tests/e2e/cross-version-wire/workspace-layout/layout-owner-written-session-release-load.unit.test.ts'
])('runs cross-version-wire when %s changes', (file) => {
  expect(classifyPrJobs([file])['cross-version-wire']).toBe(true)
})

it.each([
  'src/main/persistence/tracking-repos/worktree-identity-migration-field-coverage.test.ts',
  'src/shared/workspace-layout/workspace-layout-round-trip.test.ts',
  'src/shared/workspace-layout/persistence/workspace-layout-profile.test-fixture.ts',
  'src/shared/workspace-session/workspace-session-salvage.test.ts',
  'src/shared/workspace-layout/wire-samples/wire-samples.test.ts'
])('skips cross-version-wire for unit-only %s', (file) => {
  expect(classifyPrJobs([file])['cross-version-wire']).toBe(false)
})

it.each([
  ['src/main/github/pull-requests/files/pull-request-file-contents.ts', true],
  ['src/renderer/src/i18n/locales/en.json', true],
  ['cloud/packages/connector-contract/src/phone-pass.ts', true],
  ['src/renderer/src/App.tsx', false],
  ['src/main/github/pull-requests/files/pull-request-file-contents.test.ts', false]
])('routes %s to the main bundle build: %s', (file, expected) => {
  const jobs = classifyPrJobs([file])
  expect(jobs.main_bundle).toBe(expected)
  // The build is a step of a job that static_analysis selects.
  expect(jobs.static_analysis).toBe(true)
})
