import { expect, it } from 'vitest'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

it.each([
  'src/main/daemon/provider-relay/provider-relay-host.ts',
  'src/main/daemon/provider-relay/provider-relay-stdout-pipe.ts',
  'src/main/daemon/provider-relay/provider-relay-windows-jobs.ts'
])('runs Windows package tests when %s changes', (file) => {
  expect(classifyPrJobs([file]).package_windows_tests).toBe(true)
})
