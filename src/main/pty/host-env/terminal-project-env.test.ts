import { expect, it } from 'vitest'
import { forwardLaunchEnvToWsl, injectTerminalProjectEnv } from './terminal-project-env'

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

it('lets the project proxy replace the global proxy in terminal host env', () => {
  const spawnOptions = { env: { ...globalProxy, FOO: 'host' } }
  const env = { ...globalProxy, FOO: 'host' }

  injectTerminalProjectEnv({ ...projectProxy, FOO: 'project' }, spawnOptions, env, {})

  // win32 also lists forwarded keys in WSLENV.
  expect(spawnOptions.env).toMatchObject({ ...projectProxy, FOO: 'host' })
  expect(env).toMatchObject({ ...projectProxy, FOO: 'host' })
})

it('keeps a launch-request proxy variable over the project proxy', () => {
  const spawnOptions = {
    env: { ...globalProxy, HTTP_PROXY: 'http://launch.example.com:9000' }
  }
  const env = { ...globalProxy, HTTP_PROXY: 'http://launch.example.com:9000' }

  injectTerminalProjectEnv(projectProxy, spawnOptions, env, {
    HTTP_PROXY: 'http://launch.example.com:9000'
  })

  expect(spawnOptions.env?.HTTP_PROXY).toBe('http://launch.example.com:9000')
  expect(spawnOptions.env?.http_proxy).toBe('http://launch.example.com:9000')
  expect(env.HTTP_PROXY).toBe('http://launch.example.com:9000')
  expect(env.http_proxy).toBe('http://launch.example.com:9000')
  expect(spawnOptions.env?.HTTPS_PROXY).toBe('http://project.example.com:3128')
  expect(env.HTTPS_PROXY).toBe('http://project.example.com:3128')
})

it('mirrors a single explicit proxy alias to the other spelling before project defaults merge', () => {
  const spawnOptions = { env: { ...globalProxy } }
  const env = { ...globalProxy }

  injectTerminalProjectEnv(projectProxy, spawnOptions, env, {
    HTTP_PROXY: 'http://launch.example.com:9000'
  })

  expect(spawnOptions.env?.HTTP_PROXY).toBe('http://launch.example.com:9000')
  expect(spawnOptions.env?.http_proxy).toBe('http://launch.example.com:9000')
  expect(env.HTTP_PROXY).toBe('http://launch.example.com:9000')
  expect(env.http_proxy).toBe('http://launch.example.com:9000')
  expect(env.HTTPS_PROXY).toBe('http://project.example.com:3128')
})

it('lists the synthesized explicit proxy alias in WSLENV', () => {
  const spawnOptions = { env: { ...globalProxy } }
  const explicitEnv = { HTTP_PROXY: 'http://launch.example.com:9000' }

  injectTerminalProjectEnv(projectProxy, spawnOptions, spawnOptions.env, explicitEnv)
  forwardLaunchEnvToWsl(explicitEnv, spawnOptions.env ?? {})

  const wslenv = spawnOptions.env?.WSLENV ?? ''
  expect(wslenv.split(':')).toContain('HTTP_PROXY/u')
  expect(wslenv.split(':')).toContain('http_proxy/u')
})
