import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

import { ZEN_AGENT_SOURCE } from './session-scanner-zen-source'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('follows a custom ZENAGENT_HOME for both the project tree and the pre-project store', () => {
  vi.stubEnv('ZENAGENT_HOME', '/data/zen')

  expect(ZEN_AGENT_SOURCE.rootDirs({}, [])).toEqual([
    join('/data/zen', 'projects'),
    join('/data/zen', 'sessions')
  ])
})

it('keeps WSL homes alongside the configured home', () => {
  vi.stubEnv('ZENAGENT_HOME', '/data/zen')

  expect(ZEN_AGENT_SOURCE.rootDirs({}, ['/wsl/home/ada'])).toEqual([
    join('/data/zen', 'projects'),
    join('/wsl/home/ada', '.zenagent', 'projects'),
    join('/wsl/home/ada', '.zenagent', 'sessions'),
    join('/data/zen', 'sessions')
  ])
})

it('scans only the overridden root when a caller isolates the home', () => {
  vi.stubEnv('ZENAGENT_HOME', '/data/zen')

  expect(ZEN_AGENT_SOURCE.rootDirs({ zenSessionsDir: '/fixtures/zen-sessions' }, [])).toEqual([
    '/fixtures/zen-sessions'
  ])
})
