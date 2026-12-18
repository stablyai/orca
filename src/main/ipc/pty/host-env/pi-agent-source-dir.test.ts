import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolvePiAgentSourceDir } from './pi-agent'

const HARNESS_SUBPATH = join('.config', 'kimchi', 'harness')

describe('resolvePiAgentSourceDir', () => {
  const previousHome = process.env.HOME
  const previousPlatform = process.platform

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = previousHome
    }
    Object.defineProperty(process, 'platform', { value: previousPlatform })
  })

  it('derives the kimchi harness from the child home and ignores dir overrides', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(
      resolvePiAgentSourceDir(
        {
          HOME: '/child/home',
          KIMCHI_CODING_AGENT_DIR: '/override/kimchi',
          ORCA_KIMCHI_SOURCE_AGENT_DIR: '/stale/kimchi'
        },
        'kimchi'
      )
    ).toBe(join('/child/home', HARNESS_SUBPATH))
  })

  it('falls back to the process home for kimchi', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    process.env.HOME = '/process/home'
    expect(resolvePiAgentSourceDir({}, 'kimchi')).toBe(join('/process/home', HARNESS_SUBPATH))
  })

  it('resolves the kimchi home from USERPROFILE on Windows', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    expect(resolvePiAgentSourceDir({ USERPROFILE: 'C:\\child' }, 'kimchi')).toBe(
      join('C:\\child', HARNESS_SUBPATH)
    )
  })

  it('falls back to the host home when the child env has none', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    delete process.env.HOME
    expect(resolvePiAgentSourceDir({}, 'kimchi')).toBe(join(homedir(), HARNESS_SUBPATH))
  })

  it('keeps honoring the prime-agent dir override', () => {
    expect(
      resolvePiAgentSourceDir({ PRIME_AGENT_CODING_AGENT_DIR: '/prime/dir' }, 'prime-agent')
    ).toBe('/prime/dir')
  })
})
