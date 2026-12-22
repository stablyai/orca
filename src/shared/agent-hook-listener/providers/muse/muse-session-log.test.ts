import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveMuseSessionsDir } from './muse-session-log'

describe('resolveMuseSessionsDir', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('ignores relative overrides and XDG_DATA_HOME', () => {
    vi.stubEnv('XDG_DATA_HOME', 'relative/data')
    const dir = resolveMuseSessionsDir('also/relative')
    expect(dir.endsWith(join('.local', 'share', 'muse', 'sessions'))).toBe(true)
    expect(dir).toMatch(/^(\/|[A-Za-z]:)/)
  })

  it('honors an absolute XDG_DATA_HOME', () => {
    const root = join(process.cwd(), 'xdg')
    vi.stubEnv('XDG_DATA_HOME', root)
    expect(resolveMuseSessionsDir()).toBe(join(root, 'muse', 'sessions'))
  })
})
