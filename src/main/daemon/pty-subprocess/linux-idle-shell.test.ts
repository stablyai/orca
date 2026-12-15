import { expect, it } from 'vitest'
import { isInteractiveShellCommand } from './linux-idle-shell'

it('distinguishes interactive PTY startup arguments from shell commands and scripts', () => {
  expect(isInteractiveShellCommand('bash', ['--rcfile', '/home/user name/bash/rcfile'])).toBe(true)
  expect(isInteractiveShellCommand('bash', [])).toBe(true)
  expect(isInteractiveShellCommand('node', [])).toBe(false)
  expect(isInteractiveShellCommand('zsh', ['-l'])).toBe(true)
  expect(isInteractiveShellCommand('fish', ['-l', '-C', 'source init.fish'])).toBe(true)
  expect(isInteractiveShellCommand('bash', ['-lc', 'run-agent'])).toBe(false)
  expect(isInteractiveShellCommand('bash', ['--rcfile', 'init', 'script'])).toBe(false)
  expect(isInteractiveShellCommand('zsh', ['script'])).toBe(false)
})
