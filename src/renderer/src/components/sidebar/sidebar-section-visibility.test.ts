import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'
import { areVisibleBotSectionsFolded, sidebarSectionVisibility } from './sidebar-section-visibility'

describe('sidebarSectionVisibility', () => {
  it('shows Bots and Bot Groups together when bots are enabled by default', () => {
    const settings = getDefaultSettings('/home/me')
    expect(sidebarSectionVisibility(settings, true)).toEqual({
      projects: true,
      bots: true,
      botGroups: true,
      threads: false
    })
  })

  it('hides both Bots and Bot Groups when botsEnabled is false', () => {
    const settings = getDefaultSettings('/home/me')
    expect(sidebarSectionVisibility(settings, false)).toEqual({
      projects: true,
      bots: false,
      botGroups: false,
      threads: false
    })
  })

  it('allows hiding Bots and Bot Groups independently', () => {
    const base = getDefaultSettings('/home/me')
    expect(sidebarSectionVisibility({ ...base, showBotGroupsSection: false }, true)).toMatchObject({
      bots: true,
      botGroups: false,
      projects: true
    })
    expect(sidebarSectionVisibility({ ...base, showBotsSection: false }, true)).toMatchObject({
      bots: false,
      botGroups: true,
      projects: true
    })
  })

  it('keeps Projects visible if every sidebar section is turned off', () => {
    const settings = {
      ...getDefaultSettings('/home/me'),
      showProjectsSection: false,
      showBotsSection: false,
      showBotGroupsSection: false,
      showThreadsSection: false
    }
    expect(sidebarSectionVisibility(settings, true)).toEqual({
      projects: true,
      bots: false,
      botGroups: false,
      threads: false
    })
  })
})

describe('areVisibleBotSectionsFolded', () => {
  it('requires only currently visible bot sections to be collapsed', () => {
    expect(
      areVisibleBotSectionsFolded(new Set([BOTS_GROUP_KEY]), {
        botsShown: true,
        botGroupsShown: true
      })
    ).toBe(false)

    expect(
      areVisibleBotSectionsFolded(new Set([BOTS_GROUP_KEY]), {
        botsShown: true,
        botGroupsShown: false
      })
    ).toBe(true)

    expect(
      areVisibleBotSectionsFolded(new Set([BOT_GROUPS_GROUP_KEY]), {
        botsShown: false,
        botGroupsShown: true
      })
    ).toBe(true)

    expect(
      areVisibleBotSectionsFolded(new Set([BOTS_GROUP_KEY, BOT_GROUPS_GROUP_KEY]), {
        botsShown: true,
        botGroupsShown: true
      })
    ).toBe(true)

    expect(
      areVisibleBotSectionsFolded(new Set(), {
        botsShown: false,
        botGroupsShown: false
      })
    ).toBe(true)
  })
})
