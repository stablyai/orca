import { afterEach, describe, expect, it, vi } from 'vitest'
import { linearProjectDateLabel } from './linear-project-presentation'

describe('linearProjectDateLabel', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.skipIf(process.platform === 'win32')(
    'shows a project date on its own calendar day west of UTC',
    () => {
      vi.stubEnv('TZ', 'America/Los_Angeles')
      expect(new Date('2026-12-15').getDate()).toBe(14)

      expect(linearProjectDateLabel('2026-12-15', undefined, 'en-US')).toBe('12/15/2026')
    }
  )

  it.skipIf(process.platform === 'win32')('shows a timestamp on the local day', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')

    expect(linearProjectDateLabel('2026-12-15T03:00:00.000Z', undefined, 'en-US')).toBe(
      '12/14/2026'
    )
  })
})
