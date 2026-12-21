import { describe, expect, it } from 'vitest'
import { nextSidebarSectionsIntro } from './new-profile-cohort-seeds'

describe('nextSidebarSectionsIntro', () => {
  it('offers the intro to existing profiles at once and to new ones only after an upgrade', () => {
    expect(nextSidebarSectionsIntro(undefined, true, '1.4.0')).toBe('ready')
    expect(nextSidebarSectionsIntro(undefined, false, '1.4.0')).toEqual({ version: '1.4.0' })
    expect(nextSidebarSectionsIntro('new', true, '1.4.0')).toEqual({ version: '1.4.0' })
    expect(nextSidebarSectionsIntro({ version: '1.4.0' }, true, '1.4.0')).toEqual({
      version: '1.4.0'
    })
    expect(nextSidebarSectionsIntro({ version: '1.4.0' }, true, '1.3.9')).toEqual({
      version: '1.4.0'
    })
    expect(nextSidebarSectionsIntro({ version: '1.4.0' }, true, '1.4.1')).toBe('ready')
  })

  it('never shows a dismissed intro again', () => {
    expect(nextSidebarSectionsIntro('dismissed', true, '9.0.0')).toBe('dismissed')
    expect(nextSidebarSectionsIntro('dismissed', false, undefined)).toBe('dismissed')
  })
})
