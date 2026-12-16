import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { appUpdateNotice } from './attention-update-notices'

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
