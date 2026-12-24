import { expect, it } from 'vitest'
import { isUnsafeAgentStartupCwd } from './default-cwd'

it('treats a WSL drive mount root as the whole drive for an agent', () => {
  const mount = '\\\\wsl.localhost\\Ubuntu\\mnt\\c'
  expect(isUnsafeAgentStartupCwd(mount, 'claude --resume 1')).toBe(true)
  expect(isUnsafeAgentStartupCwd(`${mount}\\repo`, 'claude --resume 1')).toBe(false)
  expect(isUnsafeAgentStartupCwd(mount, undefined)).toBe(false)
})
