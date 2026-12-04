import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { appUpdateNotice, serverUpdatesNotice } from './attention-update-notices'

const t: Translate = (_key, fallback) => fallback

describe('appUpdateNotice', () => {
  it('leaves a pending release out of the pill, like no update', () => {
    expect(
      appUpdateNotice(
        { state: 'error', message: 'release files pending', messageCode: 'releaseNotReady' },
        t
      )
    ).toBeNull()
  })

  it('still flags a plain check failure for attention', () => {
    const notice = appUpdateNotice({ state: 'error', message: 'offline' }, t)
    expect(notice?.status).toBe('Update failed')
    expect(notice?.attention).toBe(true)
  })
})

describe('serverUpdatesNotice', () => {
  type Entry = { phase: string; withdrawn?: boolean }
  const isWithdrawn = (entry: Entry): boolean => entry.withdrawn === true

  // Running or idle, the notice counts the same failures: every one on a server still paired,
  // whether or not it can be retried, so the number does not change when the run ends.
  it('counts failures by one rule while running and once the run ends', () => {
    const entries: Entry[] = [
      { phase: 'failed' },
      { phase: 'failed' },
      { phase: 'failed', withdrawn: true },
      { phase: 'downloading' }
    ]
    const running = serverUpdatesNotice(entries, true, translate, isWithdrawn)
    expect(running?.status).toBe('Updating 2/3')

    const idle = serverUpdatesNotice(
      entries.filter((entry) => entry.phase === 'failed'),
      false,
      translate,
      isWithdrawn
    )
    expect(idle?.status).toBe('2 server updates failed')
  })

  it('shows nothing once the only failure is on a withdrawn server', () => {
    expect(
      serverUpdatesNotice([{ phase: 'failed', withdrawn: true }], false, translate, isWithdrawn)
    ).toBeNull()
  })
})
