import { expect, it } from 'vitest'
import { stripInheritedAgentSessionEnv } from './parent-agent-session-env'

it('removes the variable when only Windows-applied layers are present (#58145)', () => {
  const env = { __COMPAT_LAYER: 'DetectorsAppHealth', PATH: 'C:\\Windows' }

  stripInheritedAgentSessionEnv(env, { platform: 'win32' })

  expect(env).toEqual({ PATH: 'C:\\Windows' })
})

it('keeps the layers a user chose and matches the key case-insensitively', () => {
  const env = { __compat_layer: 'RunAsInvoker DetectorsAppHealth' }

  stripInheritedAgentSessionEnv(env, { platform: 'win32' })

  expect(env).toEqual({ __compat_layer: 'RunAsInvoker' })
})

it('leaves a non-Windows environment untouched', () => {
  const env = { __COMPAT_LAYER: 'DetectorsAppHealth' }

  stripInheritedAgentSessionEnv(env, { platform: 'linux' })

  expect(env).toEqual({ __COMPAT_LAYER: 'DetectorsAppHealth' })
})
