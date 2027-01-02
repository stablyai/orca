import { describe, expect, it } from 'vitest'
import { ConnectorHelloRequestSchema } from './hello-messages.js'
import { ConnectorBotTeamsResponseSchema } from './teams-messages.js'

const guid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const slackId = (n: number) => `U${String(n).padStart(31, '0')}`
const list = <T>(length: number, item: (index: number) => T) =>
  Array.from({ length }, (_, index) => item(index))
// `people` in all, split evenly over `count` workspaces.
const rows = (source: string, count: number, people: number, id: (n: number) => string) =>
  list(count, (row) => ({
    source,
    workspaceId: guid(row),
    members: list(people / count, (n) => id((row * people) / count + n))
  }))
const hello = (sharedAppWorkspaces: unknown[], bots = 1) => ({
  v: 1,
  contract: 1,
  hostName: 'studio',
  platform: 'darwin',
  runtime: 'desktop',
  orcaVersion: '1.0.0',
  promptKinds: [],
  features: [],
  sources: ['slack', 'teams'],
  bots: list(bots, (n) => ({
    id: guid(n),
    name: 'n'.repeat(200),
    agent: 'claude',
    paused: false,
    handle: 'h'.repeat(64),
    members: list(200, slackId),
    sharedAppWorkspaces,
    sharedWith: list(50, (share) => ({ shareId: guid(share), accountId: guid(share) })),
    botPurpose: 'p'.repeat(1000)
  }))
})
const accepts = (workspaces: unknown[]) =>
  ConnectorHelloRequestSchema.safeParse(hello(workspaces)).success

describe('Teams in a hello', () => {
  it('fits the fullest one: 20 assistants, each with 200 people in Slack and 200 in Teams', () => {
    const full = hello(
      [
        ...rows('slack', 8, 200, slackId),
        ...rows('teams', 8, 200, guid),
        ...rows('linear', 16, 400, guid),
        ...rows('github', 8, 0, guid)
      ],
      20
    )
    // The server refuses a larger body, and with it every assistant of the computer.
    expect(JSON.stringify(full).length).toBeLessThan(1024 * 1024)
    const { bots } = ConnectorHelloRequestSchema.parse(full)
    const teams = bots?.[19]?.sharedAppWorkspaces?.filter((row) => row.source === 'teams') ?? []
    expect(teams.flatMap((row) => row.members)).toEqual(list(200, guid))
  })

  it('counts people over all companies, apart from the other sources', () => {
    expect(accepts(rows('teams', 1, 200, guid))).toBe(true)
    expect(accepts([...rows('teams', 2, 200, guid), ...rows('teams', 1, 1, guid)])).toBe(false)
    expect(accepts(rows('teams', 9, 9, guid))).toBe(false)
    expect(accepts([...rows('teams', 8, 8, guid), ...rows('linear', 25, 25, guid)])).toBe(false)
  })

  it('counts places and their people over the apps every bot shares', () => {
    const places = (count: number, people: number) =>
      accepts([...rows('linear', count, people, guid), ...rows('github', 12, 0, guid)])
    expect(places(12, 396)).toBe(true)
    expect(places(13, 13)).toBe(false)
    expect(places(12, 408)).toBe(false)
    // What an app that knows only 8 places sends at most.
    expect(accepts(rows('linear', 8, 400, guid))).toBe(true)
  })
})

it("reads a newer cloud's Teams state as unknown, never as not connected", () => {
  const company = { companyId: guid(1), since: 1_800_000_000_000 }
  expect(
    ConnectorBotTeamsResponseSchema.parse({
      companies: [
        { ...company, state: 'review' },
        { ...company, state: 'a_newer_state' }
      ]
    }).companies.map(({ state }) => state)
  ).toEqual(['review', 'unknown'])
})

it('never refuses a hello for the team a bot is shared with everyone of', () => {
  const readBack = (sharedWithEveryoneOf: unknown) => {
    const { bots, ...rest } = hello([])
    const parsed = ConnectorHelloRequestSchema.parse({
      ...rest,
      bots: bots.map((bot) => ({ ...bot, sharedWithEveryoneOf }))
    })
    return parsed.bots?.[0]?.sharedWithEveryoneOf
  }
  expect(readBack(`org_${guid(1)}`)).toBe(`org_${guid(1)}`)
  expect([undefined, null, '', guid(1), `ORG_${guid(1)}`, 7].map(readBack)).toEqual(
    list(6, () => undefined)
  )
})
