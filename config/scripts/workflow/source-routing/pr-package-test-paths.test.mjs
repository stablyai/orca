import { globSync } from 'node:fs'
import { expect, it } from 'vitest'
import { WINDOWS_BOUNDARY_TESTS, isWindowsBoundaryPath } from './pr-package-test-paths.mjs'

// A Windows-only test file skips itself on the ubuntu unit shards, so this list is its only run.
const windowsOnlyTestFiles = ['src', 'config', 'tests'].flatMap((root) =>
  ['windows', 'win32'].flatMap((kind) =>
    globSync(`${root}/**/*.${kind}.test.ts*`, {
      cwd: process.cwd(),
      exclude: ['**/node_modules/**']
    }).map((file) => file.replaceAll('\\', '/'))
  )
)

it('runs every Windows-only test file in the Windows package tests job', () => {
  expect(windowsOnlyTestFiles.length).toBeGreaterThan(5)
  expect(windowsOnlyTestFiles.filter((file) => !WINDOWS_BOUNDARY_TESTS.includes(file))).toEqual([])
})

it.each([
  'src/main/agent-hooks/installation/commands/windows-hook-command.ts',
  'src/main/cli/launchers/cli-dev-launcher.ts',
  'src/main/daemon/executable-host/windows/daemon-host-manifest.ts',
  'src/main/daemon/pty-subprocess/spawn-environment.ts',
  'src/main/grok/windows-grok-hook-script.ts',
  'src/shared/shell/launch/powershell-native-argument.ts'
])('runs the Windows package tests when %s changes', (file) => {
  expect(isWindowsBoundaryPath(file)).toBe(true)
})
