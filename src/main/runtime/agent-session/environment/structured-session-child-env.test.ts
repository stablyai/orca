import { expect, it } from 'vitest'
import { mergeSessionEnvironment } from './structured-session-child-env'

it('blocks scrubbed case-variants in mergeSessionEnvironment without deleting agent-owned keys', () => {
  const merged = mergeSessionEnvironment(
    {
      dsh_permission_mode: 'danger-full-access',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'false',
      FOO: 'from-session',
      'APP LABEL': 'keep',
      'BAD=KEY': 'drop'
    },
    {
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      foo: 'from-agent'
    },
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update'],
    'win32'
  )

  expect(merged.env).toEqual({
    'APP LABEL': 'keep',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    foo: 'from-agent'
  })
  expect([...merged.inheritedEnvToDelete].sort()).toEqual(
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update', 'dsh_permission_mode'].sort()
  )
})

it('lets the project proxy environment replace the global proxy environment', () => {
  const projectProxy = {
    HTTP_PROXY: 'http://project.example.com:3128',
    HTTPS_PROXY: 'http://project.example.com:3128',
    ALL_PROXY: 'http://project.example.com:3128',
    http_proxy: 'http://project.example.com:3128',
    https_proxy: 'http://project.example.com:3128',
    all_proxy: 'http://project.example.com:3128',
    NO_PROXY: 'localhost',
    no_proxy: 'localhost'
  }
  const globalProxy = {
    HTTP_PROXY: 'http://global.example.com:8080',
    HTTPS_PROXY: 'http://global.example.com:8080',
    ALL_PROXY: 'http://global.example.com:8080',
    http_proxy: 'http://global.example.com:8080',
    https_proxy: 'http://global.example.com:8080',
    all_proxy: 'http://global.example.com:8080',
    NO_PROXY: 'global.internal',
    no_proxy: 'global.internal'
  }
  for (const platform of ['linux', 'win32'] as const) {
    const merged = mergeSessionEnvironment(
      { ...projectProxy, KEEP: 'session' },
      { ...globalProxy },
      [],
      platform
    )
    expect(merged.env).toEqual({ ...projectProxy, KEEP: 'session' })
  }
})

it('keeps an explicit launch proxy variable over the project proxy', () => {
  const merged = mergeSessionEnvironment(
    {
      HTTP_PROXY: 'http://project.example.com:3128',
      HTTPS_PROXY: 'http://project.example.com:3128',
      http_proxy: 'http://project.example.com:3128',
      https_proxy: 'http://project.example.com:3128'
    },
    {
      HTTP_PROXY: 'http://global.example.com:8080',
      HTTPS_PROXY: 'http://global.example.com:8080',
      http_proxy: 'http://global.example.com:8080',
      https_proxy: 'http://global.example.com:8080'
    },
    [],
    'linux',
    { HTTP_PROXY: 'http://launch.example.com:9000' }
  )

  // Explicit launch env is applied after the merge; leaving HTTP_PROXY untouched lets it win.
  expect(merged.env.HTTP_PROXY).toBe('http://global.example.com:8080')
  expect(merged.env.HTTPS_PROXY).toBe('http://project.example.com:3128')
  expect(merged.env.http_proxy).toBe('http://project.example.com:3128')
})
