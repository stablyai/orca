import { expect, it } from 'vitest'
import { resolveWindowsShellLaunchArgs } from './shell-args'

it('delivers a fitting startup command in argv and leaves oversized input entirely to stdin', () => {
  const cwd = `C:\\Users\\alice\\${'nested-project-folder\\'.repeat(5)}repo`
  const launch = (command?: string) =>
    resolveWindowsShellLaunchArgs('pwsh.exe', cwd, cwd, undefined, command)
  const short = launch(`orca ${'x'.repeat(500)}`)
  expect(short.startupCommandDeliveredInShellArgs).toBe(true)
  const oversized = launch(`orca ${'x'.repeat(5995)}`)
  expect(oversized.startupCommandDeliveredInShellArgs).toBeUndefined()
  expect(oversized.shellArgs).toEqual(launch().shellArgs)
})
