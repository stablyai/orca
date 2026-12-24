import { expect, it } from 'vitest'
import { assertSafeAgentStartupCwd, isUnsafeAgentStartupCwd } from './default-cwd'

const AGENT = 'claude --resume 1'

it.each([
  ['/', true],
  ['\\\\wsl.localhost\\Ubuntu\\', true],
  ['D:\\', false],
  ['\\\\wsl.localhost\\Ubuntu\\mnt\\c', false]
])('calls %s unsafe for an agent only when the startup guard refuses it', (cwd, unsafe) => {
  expect(isUnsafeAgentStartupCwd(cwd, AGENT)).toBe(unsafe)
  const guard = expect(() =>
    assertSafeAgentStartupCwd(cwd, AGENT, { allowExplicitWindowsDriveRoot: true })
  )
  if (unsafe) {
    guard.toThrow('requires a non-root workspace')
  } else {
    guard.not.toThrow()
  }
  expect(isUnsafeAgentStartupCwd(cwd, undefined)).toBe(false)
})
