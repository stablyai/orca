import { afterEach, expect, it, vi } from 'vitest'
import { buildInheritedLocalPtyEnvironment } from './local-pty-spawn-environment'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('cannot resurrect a removed Windows credential through an inherited alias while keeping an explicit replacement', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('OPENAI_API_KEY', undefined)
  vi.stubEnv('openai_api_key', 'synthetic-stale-key')
  const removed = buildInheritedLocalPtyEnvironment(undefined, ['OPENAI_API_KEY'])
  expect(removed.openai_api_key).toBeUndefined()
  expect(removed.OPENAI_API_KEY).toBeUndefined()
  const replaced = buildInheritedLocalPtyEnvironment({ OPENAI_API_KEY: 'synthetic-explicit-key' }, [
    'openai_api_key'
  ])
  expect(replaced.openai_api_key).toBeUndefined()
  expect(replaced.OPENAI_API_KEY).toBe('synthetic-explicit-key')
})
