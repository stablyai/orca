import { afterEach, expect, it, vi } from 'vitest'
import { withoutFullAccessCommand } from './agent-full-access-args'
import { setAgentFullAccessPolicy } from './agent-full-access-policy'

afterEach(() => {
  vi.restoreAllMocks()
  setAgentFullAccessPolicy(() => false)
})

// #78808 rescanned the entire command for every argument under team policy.
it.each(['resume', 'fork'])('bounds Codex %s scans under team policy', (action) => {
  setAgentFullAccessPolicy(() => true)
  const command = [
    'codex',
    action,
    ...Array(256).fill('word'),
    '--',
    '-s',
    'danger-full-access'
  ].join(' ')
  const scans = vi.spyOn(Array.prototype, 'findIndex')
  const result = withoutFullAccessCommand('codex', command, 'posix')
  const count = scans.mock.calls.length
  expect(count).toBeLessThan(32)
  expect(result).toContain('read-only')
  expect(result.endsWith(command.slice('codex '.length))).toBe(true)
})
