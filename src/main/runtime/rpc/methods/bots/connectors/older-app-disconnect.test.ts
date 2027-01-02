import { expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { withoutOlderAppPeople } from './older-app-disconnect'

const person = (id: string, source: string, workspaceId: string) => ({
  id,
  name: id,
  source,
  workspaceId
})
const ann = person('ann', 'linear', 'acme')
const bob = person('bob', 'github', '1')
const cy = person('cy', 'github', '2')
const dora = person('dora', 'discord', '3')
const takenOff = person('carol', 'linear', 'beta')
const acme = { workspaceId: 'acme', workspaceName: 'Acme' }
const beta = { workspaceId: 'beta', workspaceName: 'Beta' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an update reads only these fields.
const saved = {
  linearWorkspaces: [acme, beta],
  github: {},
  discordServers: [{ guildId: '3', guildName: 'Guild' }],
  members: [ann, bob, cy, dora]
} as unknown as Bot

const peopleAfter = (updates: BotHostUpdates) =>
  applyBotUpdates(saved, withoutOlderAppPeople(updates)).members.map(({ id }) => id)

it('never lets back in someone taken off while an older app disconnects a place', () => {
  expect(peopleAfter({ linearWorkspaces: [beta], members: [takenOff, bob, cy, dora] })).toEqual([
    'bob',
    'cy',
    'dora'
  ])
  expect(
    peopleAfter({ github: { removedInstallationIds: ['1'] }, members: [ann, takenOff, cy, dora] })
  ).toEqual(['ann', 'cy', 'dora'])
  expect(peopleAfter({ github: null, members: [ann, takenOff, dora] })).toEqual(['ann', 'dora'])
  expect(peopleAfter({ discordServers: [], members: [ann, takenOff, bob, cy] })).toEqual([
    'ann',
    'bob',
    'cy'
  ])
})

it('clears people of a removed place that the app did not know of yet', () => {
  expect(peopleAfter({ linearWorkspaces: [beta], removeMembers: [] })).toEqual([
    'bob',
    'cy',
    'dora'
  ])
  expect(peopleAfter({ github: { removedInstallationIds: ['1'] }, removeMembers: [] })).toEqual([
    'ann',
    'cy',
    'dora'
  ])
  expect(peopleAfter({ github: null, removeMembers: [] })).toEqual(['ann', 'dora'])
})

it('still saves the people an update without a connection sends', () => {
  expect(peopleAfter({ members: [takenOff] })).toEqual(['carol'])
})
