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
  'src/shared/workspace-layout/persistence/workspace-layout-save.ts',
  'src/shared/__fixtures__/layout-owner-written-session.json',
  'src/shared/workspace-session/workspace-session-state-types.ts'
])('runs cross-version-wire when %s changes', (file) => {
  expect(classifyPrJobs([file])['cross-version-wire']).toBe(true)
})
