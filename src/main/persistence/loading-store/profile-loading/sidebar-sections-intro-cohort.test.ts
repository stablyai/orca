import { applySidebarIntroUpdate } from '../../../../shared/settings/sidebar-sections-intro'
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

it('restores only preview changes still owned after a restart and independent edits', () => {
  type Settings = Parameters<typeof applySidebarIntroUpdate>[0]
  let state: Settings = { sidebarSectionsIntro: 'ready' }
  const write = (patch: Settings) => {
    applySidebarIntroUpdate(state, patch)
    state = { ...state, ...patch }
  }
  write({ sidebarSectionsIntro: 'preview', showThreadsSection: true })
  write({ sidebarSectionsIntro: 'preview', showBotsSection: false })
  state = JSON.parse(JSON.stringify(state))
  state.sidebarSectionsIntro = nextSidebarSectionsIntro(state.sidebarSectionsIntro, true, '1.4.1')
  write({ showBotsSection: true })
  write({ showBotsSection: false })
  write({ sidebarSectionsIntro: 'restore' })
  expect(state).toEqual({
    sidebarSectionsIntro: 'dismissed',
    showThreadsSection: false,
    showBotsSection: false
  })
})

it('keeps the last visible section when other sections were independently hidden', () => {
  for (const botsAvailable of [true, false]) {
    const state = {
      sidebarSectionsIntro: { undo: { showThreadsSection: false } },
      showProjectsSection: false,
      showBotsSection: !botsAvailable,
      showThreadsSection: true
    }
    const restore: Parameters<typeof applySidebarIntroUpdate>[1] = {
      sidebarSectionsIntro: botsAvailable ? 'restore' : 'restore-without-bots'
    }
    applySidebarIntroUpdate(state, restore)
    expect(restore).toEqual({ sidebarSectionsIntro: 'dismissed' })
  }
})
