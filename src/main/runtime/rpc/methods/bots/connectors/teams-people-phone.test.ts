import { expect, it } from 'vitest'
import {
  BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY,
  BOT_RUNTIME_CAPABILITIES
} from '#shared/bot-runtime-capabilities'
import { BOT_TEAMS_METHODS } from './bots-teams'

it('lets a phone find people in Teams, says so, and keeps every other call of Teams from it', () => {
  const open = BOT_TEAMS_METHODS.filter(({ callers }) => callers.phone !== 'refused')
  expect(open.map(({ name }) => name)).toEqual(['bots.teams.people'])
  expect(BOT_RUNTIME_CAPABILITIES).toContain(BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY)
})
