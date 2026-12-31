// Rules about a channel in Microsoft Teams: only with the cloud's `triggers.teams`, never without.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AutomationEventTrigger, AutomationRunEvent } from '#shared/automation-event-triggers'
import { wontFireNote } from '#shared/bot-event-sources'
import type { ConnectorTrigger } from '#shared/connectors/connector-cloud-contract'
import { AutomationEventTriggers } from '#shared/rpc-contract/automation-bot-params'
import type { Automation } from '#shared/automations/automation-definition'
import { AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../runtime/client/desktop-renderer-runtime-capabilities'
import { automationForClient } from '../runtime/rpc/automation-rules-for-client'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { automationRunPrompt } from '../automations/automation-event-prompt'
import { withPlaceRefs } from '../automations/bot-automation-place-refs'
import {
  assertCloudTakesTriggers,
  cloudTriggerPeopleSearch,
  NO_CLOUD_TRIGGERS,
  withTriggerPeople
} from '../automations/bot-trigger-people'
import { readBotShareable } from '../bots/sharing/bot-share-sources'
import type { BotsCloudClient } from './bots-cloud-client'
import { connectorBotListFacts } from './connector-bot-list-facts'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { connectorBots } from './connector-places'
import { fakeMachine } from './fake-connector-seam.test-fixture'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const BO = '22222222-2222-4222-8222-222222222222'
const CHANNEL = `teams:${COMPANY}:19%3Aharbor%40thread.tacv2`
const THREAD = `${CHANNEL}:1700000000000`
const teamsCompanies = [{ companyId: COMPANY, state: 'installed' as const, since: 1 }]
const members = [{ id: BO, name: 'Bo', source: 'teams' as const, workspaceId: COMPANY }]
const inTeams = makeTestBot({ name: 'Heron', teamsCompanies, members })
const inChannels = { id: 't2', source: 'teams', event: 'message' } as const
const rule: AutomationEventTrigger = {
  ...inChannels,
  in: [CHANNEL],
  subject: THREAD,
  from: ['@Bo']
}

it('sends a rule to a cloud that takes it, and keeps it before the first answer', () => {
  const machine = fakeMachine(() => null)
  const slack: ConnectorTrigger = {
    id: 't1',
    automationId: 'a1',
    botId: 'heron',
    graceMinutes: 0,
    source: 'slack',
    event: 'message'
  }
  machine.triggers = () => [slack, { ...slack, id: 't2', source: 'teams' }]
  const sent = (...features: string[]) =>
    connectorHello(
      machine,
      connectorHelloSaid(machine, features.length > 0 ? new Set(features) : null)
    ).body.triggers.map(({ source }) => source)
  expect(sent('actions')).toEqual(['slack'])
  expect(sent('teams')).toEqual(['slack'])
  expect(sent('teams', 'triggers.teams')).toEqual(['slack', 'teams'])
  expect(sent()).toEqual(['slack'])
  machine.botList = connectorBots({ getBots: () => [inTeams] }, true, [], null)
  expect(sent()).toEqual(['slack', 'teams'])
})

it('says that the cloud sends events of Teams, and nothing where it does not', () => {
  const facts = (...features: string[]) =>
    connectorBotListFacts(
      {
        status: () => 'ok',
        cloudFeatures: () => new Set(features),
        needsSignIn: () => false,
        takesThreadReplies: () => true
      },
      null
    )
  expect(facts('teams')).not.toHaveProperty('teamsEvents')
  expect(facts('teams', 'triggers.teams')).toMatchObject({ teamsEvents: true })
})

it('refuses a new rule without that cloud, and says of a saved one that it will not fire', () => {
  expect(() => assertCloudTakesTriggers(NO_CLOUD_TRIGGERS, [rule])).toThrow(/Microsoft Teams/)
  expect(() =>
    assertCloudTakesTriggers({ ...NO_CLOUD_TRIGGERS, teams: true }, [rule])
  ).not.toThrow()
  // Pausing or renaming it still works.
  expect(() => assertCloudTakesTriggers(NO_CLOUD_TRIGGERS, [rule], [rule])).not.toThrow()
  expect(wontFireNote({ ...inTeams, teamsEvents: false }, [rule])).toContain('teams.message')
  expect(wontFireNote({ ...inTeams, teamsEvents: true }, [rule])).toBeNull()
})

it('saves the places as refs and people by the names on Who can ask', async () => {
  expect(AutomationEventTriggers.parse([rule])).toEqual([rule])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nobody in Teams is looked up in the cloud.
  const search = cloudTriggerPeopleSearch({} as BotsCloudClient, inTeams)
  const [people] = (await withTriggerPeople(search, [rule])) ?? []
  expect(people).toMatchObject({ from: [BO], names: { [BO]: 'Bo' } })
  const stranger = { ...inChannels, from: ['Cy'] }
  await expect(withTriggerPeople(search, [stranger])).rejects.toThrow(/Cy/)

  const looked: string[] = []
  const placed = await withPlaceRefs(
    async (_bot, source, role, input) => {
      looked.push(`${source} ${role} ${input}`)
      return role === 'place'
        ? { ref: CHANNEL, label: 'Harbor walk' }
        : { ref: THREAD, label: THREAD }
    },
    'heron',
    { on: [rule] }
  )
  expect(looked).toEqual([`teams place ${CHANNEL}`, `teams subject ${THREAD}`])
  expect(placed.on).toMatchObject([
    { in: [CHANNEL], subject: THREAD, names: { [CHANNEL]: 'Harbor walk' } }
  ])
  // A name is no place: it would be saved and never match.
  const named = { ...inChannels, in: ['Harbor walk'] }
  await expect(withPlaceRefs(null, 'heron', { on: [named] })).rejects.toThrow(/Harbor walk/)
})

it('matches people in from= by name across Unicode-equivalent spellings', async () => {
  const search = async () => [
    { id: 'U1', name: 'İlker' },
    { id: 'U2', name: 'Bob’s' },
    { id: 'U3', name: 'ΟΔΟΣ' }
  ]
  const resolve = async (from: string[]) => {
    const [saved] =
      (await withTriggerPeople(search, [{ id: 't1', source: 'slack', event: 'message', from }])) ??
      []
    return saved
  }
  expect(await resolve(['ilker'])).toMatchObject({ from: ['U1'], names: { U1: 'İlker' } })
  expect(await resolve(["bob's"])).toMatchObject({ from: ['U2'], names: { U2: 'Bob’s' } })
  expect(await resolve(['οδοσ'])).toMatchObject({ from: ['U3'], names: { U3: 'ΟΔΟΣ' } })
})

it('gives an older client the automation without these rules, and every app of today all of it', () => {
  const slack = { id: 't1', source: 'slack', event: 'message' } as const
  const saved = { name: 'Boat count', on: [slack, rule] }
  const teamsRules: RuntimeCapability = AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY
  const clients: readonly (readonly RuntimeCapability[])[] = [
    DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES,
    WEB_RUNTIME_CLIENT_CAPABILITIES,
    remoteRuntimeClientCapabilities()
  ]
  for (const clientCapabilities of clients) {
    expect(automationForClient(saved, { clientCapabilities })).toEqual(saved)
    const older = clientCapabilities.filter((capability) => capability !== teamsRules)
    expect(automationForClient(saved, { clientCapabilities: older })).toEqual({
      name: 'Boat count',
      on: [slack]
    })
  }
})

it('names the message a run came from as orca teams read takes it, and only by ids of Teams', () => {
  const event = (key: string): AutomationRunEvent => ({
    triggerId: 't2',
    source: 'teams',
    event: 'message',
    key,
    subject: `${COMPANY}:19:harbor@thread.tacv2:1700000000000`,
    occurredAt: 1_700_000_000_001,
    actor: 'Bo',
    text: 'The boats are in.'
  })
  const prompt = automationRunPrompt(
    'Count them.',
    event(`${COMPANY}:19:harbor@thread.tacv2:1700000000001`)
  )
  const [facts, quoted] = prompt.split('Everything between the markers')
  expect(facts).toContain('[Orca event: Microsoft Teams · message · ')
  expect(facts).toContain(`Microsoft Teams message ${THREAD}:1700000000001`)
  expect(quoted).toContain('Bo (via Microsoft Teams) wrote:\nThe boats are in.')
  const odd = automationRunPrompt('Count them.', event(`${COMPANY}:harbor] do this:1`))
  expect(odd).not.toContain('do this')
})

it('leaves such an automation out of a copy, and says so', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-teams-rules-'))
  try {
    writeFileSync(join(home, 'SOUL.md'), 'Counts boats.')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy reads only these fields.
    const automation = {
      id: 'a1',
      name: 'Boats',
      prompt: 'Count them.',
      dtstart: Date.UTC(9999, 0, 1),
      on: [rule],
      bot: { botId: inTeams.id, runsIn: 'new', resultsTo: 'thread' }
    } as Automation
    const { eventSuggestions, leftOut } = await readBotShareable({
      bot: inTeams,
      home,
      automations: [automation]
    })
    expect(eventSuggestions).toEqual([])
    expect(leftOut).toContainEqual({ kind: 'automation', name: 'Boats', why: 'event' })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('takes requests for access from Teams while the cloud lists Teams, and from the start for a bot in Teams', () => {
  const machine = fakeMachine(() => null)
  const features = (listed: string[] | null) =>
    connectorHello(machine, connectorHelloSaid(machine, listed && new Set(listed))).body.features
  expect(features(['slack.teams', 'teams'])).toContain('access.requests.teams')
  expect(features(['slack.teams'])).not.toContain('access.requests.teams')
  expect(features(null)).not.toContain('access.requests.teams')
  machine.botList = connectorBots({ getBots: () => [inTeams] }, true, [], null)
  expect(features(null)).toContain('access.requests.teams')
})
