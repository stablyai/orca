import { describe, expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../shared/automation-event-triggers'
import { botsCloudClient } from '../connector-cloud/bots-cloud-client'
import { requestConnector } from '../connector-cloud/connector-cloud-request'
import {
  assertCloudTakesTriggers,
  CI_FINISHED_TRIGGERS_UNSUPPORTED,
  cloudTriggerPeopleSearch,
  EXCEPT_TRIGGERS_UNSUPPORTED,
  PROJECT_TRIGGERS_UNSUPPORTED,
  type TriggerPeopleSearch,
  withTriggerPeople
} from './bot-trigger-people'

const ALL = {
  own: true,
  github2: true,
  workflows: true,
  ciFinished: true,
  except: true,
  project: true
}

describe('assertCloudTakesTriggers: github.ci_finished', () => {
  const subject = 'stablyai/orca#482'
  const ciFinished: AutomationEventTrigger = {
    id: 'r1',
    source: 'github',
    event: 'ci_finished',
    subject
  }
  const ciPassed: AutomationEventTrigger = {
    id: 'r2',
    source: 'github',
    event: 'ci_passed',
    subject
  }

  it('takes a new rule only from an Orca Cloud that sends it, and keeps one already saved', () => {
    expect(() => assertCloudTakesTriggers(ALL, [ciFinished])).not.toThrow()
    expect(() => assertCloudTakesTriggers({ ...ALL, ciFinished: false }, [ciFinished])).toThrow(
      CI_FINISHED_TRIGGERS_UNSUPPORTED
    )
    expect(() =>
      assertCloudTakesTriggers({ ...ALL, ciFinished: false }, [ciFinished], [ciFinished])
    ).not.toThrow()
    expect(() => assertCloudTakesTriggers({ ...ALL, ciFinished: false }, [ciPassed])).not.toThrow()
  })
})

describe('except=', () => {
  const ci = 'aaaaaaaa-0000-4000-8000-000000000001'
  const sam = 'aaaaaaaa-0000-4000-8000-000000000002'
  const moved: AutomationEventTrigger = {
    id: 'r1',
    source: 'linear',
    event: 'issue_moved',
    from: ['@sam'],
    exceptFrom: ['@ci']
  }

  it('is refused by an Orca Cloud without triggers.except, which would start on those people', () => {
    expect(() => assertCloudTakesTriggers({ ...ALL, except: false }, [moved])).toThrow(
      EXCEPT_TRIGGERS_UNSUPPORTED
    )
    expect(() =>
      assertCloudTakesTriggers({ ...ALL, except: false }, [moved], [moved])
    ).not.toThrow()
    expect(() => assertCloudTakesTriggers(ALL, [moved])).not.toThrow()
  })

  it("looks its people up as ids beside from='s, with their names", async () => {
    const people = new Map([
      ['ci', { id: ci, name: 'ci' }],
      ['sam', { id: sam, name: 'Sam' }]
    ])
    const [rule] =
      (await withTriggerPeople(
        async (_source, query) => [people.get(query) ?? []].flat(),
        [moved]
      )) ?? []
    expect(rule).toMatchObject({
      from: [sam],
      exceptFrom: [ci],
      names: { [sam]: 'Sam', [ci]: 'ci' }
    })
  })

  it('scopes saved-id reuse to the event source so one source id does not bypass another lookup', async () => {
    const savedSlack: AutomationEventTrigger = {
      id: 'r-slack',
      source: 'slack',
      event: 'mentioned',
      from: ['U0123ABCD'],
      names: { U0123ABCD: 'Slack Sam' }
    }
    const githubRule: AutomationEventTrigger = {
      id: 'r-gh',
      source: 'github',
      event: 'pr_opened',
      exceptFrom: ['U0123ABCD']
    }
    const [resolved] =
      (await withTriggerPeople(
        async (source, query) =>
          source === 'github' && query === 'U0123ABCD' ? [{ id: '42', name: 'U0123ABCD' }] : [],
        [githubRule],
        [savedSlack]
      )) ?? []
    expect(resolved).toMatchObject({
      exceptFrom: ['42'],
      names: { '42': 'U0123ABCD' }
    })
  })
})

describe('project=', () => {
  const inWeb: AutomationEventTrigger = {
    id: 'r1',
    source: 'linear',
    event: 'mentioned',
    project: ['linear:org-1:project:p-web']
  }

  it('is refused by an Orca Cloud without triggers.project, which would start on every project', () => {
    expect(() => assertCloudTakesTriggers({ ...ALL, project: false }, [inWeb])).toThrow(
      PROJECT_TRIGGERS_UNSUPPORTED
    )
    expect(() =>
      assertCloudTakesTriggers({ ...ALL, project: false }, [inWeb], [inWeb])
    ).not.toThrow()
    expect(() => assertCloudTakesTriggers(ALL, [inWeb])).not.toThrow()
  })
})

describe('a person every linked Slack workspace lists', () => {
  const fromSam: AutomationEventTrigger = {
    id: 'r1',
    source: 'slack',
    event: 'mentioned',
    from: ['@Sam']
  }
  // Orca Cloud's merged lists, workspace by workspace: an Enterprise Grid user keeps one id in each.
  const listing =
    (...people: { id: string; name: string }[]): TriggerPeopleSearch =>
    async () =>
      people

  it.each([
    [
      'the same name',
      [
        { id: 'W0123SAM', name: 'Sam' },
        { id: 'W0123SAM', name: 'Sam' }
      ]
    ],
    [
      'a guest label first',
      [
        { id: 'W0123SAM', name: 'Sam (guest)' },
        { id: 'W0123SAM', name: 'Sam' }
      ]
    ],
    [
      'differently cased names',
      [
        { id: 'W0123SAM', name: 'Sam' },
        { id: 'W0123SAM', name: 'sam' }
      ]
    ]
  ])('resolves one id listed under %s', async (_, people) => {
    const [rule] = (await withTriggerPeople(listing(...people), [fromSam])) ?? []
    expect(rule).toMatchObject({ from: ['W0123SAM'], names: { W0123SAM: 'Sam' } })
  })

  it('keeps two people who share a name ambiguous, naming each id once', async () => {
    const search = listing(
      { id: 'W0123SAM', name: 'Sam' },
      { id: 'U0456SAM', name: 'Sam' },
      { id: 'W0123SAM', name: 'Sam' }
    )
    await expect(withTriggerPeople(search, [fromSam])).rejects.toThrow(
      /pass one of these ids: W0123SAM \(Sam\), U0456SAM \(Sam\)$/
    )
  })
})

describe('Slack bots and apps in from= and except=', () => {
  it('accepts Slack B bot ids directly in from= and except= without searching', async () => {
    let searched = false
    const search: TriggerPeopleSearch = async () => {
      searched = true
      return []
    }
    const rule: AutomationEventTrigger = {
      id: 'r1',
      source: 'slack',
      event: 'mentioned',
      from: ['B0123BOT'],
      exceptFrom: ['B0456SKIP']
    }
    const [resolved] = (await withTriggerPeople(search, [rule])) ?? []
    expect(searched).toBe(false)
    expect(resolved).toMatchObject({
      from: ['B0123BOT'],
      exceptFrom: ['B0456SKIP']
    })
  })

  it('resolves @Some App to the Slack app labeled "Some App (app)" and bots labeled "(bot)"', async () => {
    const search: TriggerPeopleSearch = async (_source, query) => {
      if (query === 'Some App' || query === 'Some App (app)') {
        return [{ id: 'U0123APP', name: 'Some App (app)' }]
      }
      if (query === 'Triage Helper') {
        return [{ id: 'U0456BOT', name: 'Triage Helper (bot)' }]
      }
      return []
    }
    const rules: AutomationEventTrigger[] = [
      { id: 'r1', source: 'slack', event: 'mentioned', from: ['@Some App'] },
      { id: 'r2', source: 'slack', event: 'mentioned', from: ['@Some App (app)'] },
      { id: 'r3', source: 'slack', event: 'message', from: ['@Triage Helper'] }
    ]
    const resolved = await withTriggerPeople(search, rules)
    expect(resolved).toMatchObject([
      { from: ['U0123APP'], names: { U0123APP: 'Some App (app)' } },
      { from: ['U0123APP'], names: { U0123APP: 'Some App (app)' } },
      { from: ['U0456BOT'], names: { U0456BOT: 'Triage Helper (bot)' } }
    ])
  })

  it('keeps human lookups unchanged and refuses ambiguity between a person and an app', async () => {
    const search: TriggerPeopleSearch = async () => [
      { id: 'U0111SAM', name: 'Sam' },
      { id: 'U0222APP', name: 'Sam (app)' }
    ]
    const fromSam: AutomationEventTrigger = {
      id: 'r1',
      source: 'slack',
      event: 'mentioned',
      from: ['@Sam']
    }
    await expect(withTriggerPeople(search, [fromSam])).rejects.toThrow(
      /pass one of these ids: U0111SAM \(Sam\), U0222APP \(Sam \(app\)\)$/
    )

    const [explicitApp] =
      (await withTriggerPeople(search, [{ ...fromSam, from: ['@Sam (app)'] }])) ?? []
    expect(explicitApp).toMatchObject({
      from: ['U0222APP'],
      names: { U0222APP: 'Sam (app)' }
    })

    // Guest labels on humans are not stripped, and non-Slack sources keep exact matching.
    await expect(
      withTriggerPeople(async () => [{ id: 'W0123SAM', name: 'Sam (guest)' }], [fromSam])
    ).rejects.toThrow(/pass one of these ids: W0123SAM \(Sam \(guest\)\)$/)

    const linearRule: AutomationEventTrigger = {
      id: 'r2',
      source: 'linear',
      event: 'mentioned',
      from: ['@Some App']
    }
    await expect(
      withTriggerPeople(
        async () => [{ id: 'aaaaaaaa-0000-4000-8000-000000000009', name: 'Some App (app)' }],
        [linearRule]
      )
    ).rejects.toThrow(/pass one of these ids: aaaaaaaa-0000-4000-8000-000000000009/)
  })
})

describe('cloudTriggerPeopleSearch: Slack apps', () => {
  it('asks the cloud to include other apps only for from= lookups, never for pickers', async () => {
    const paths: string[] = []
    const client = botsCloudClient({
      call: (path, body, schema, options) => {
        paths.push(path)
        return requestConnector(
          {
            fetchImpl: async () => Response.json({ members: [], complete: true }),
            url: `https://cloud.test${path}`,
            body,
            ...options
          },
          schema
        )
      }
    })
    const slack = { appId: 'A1', teamId: 'T1' }
    const bot = { id: 'bot-1', slack, slackApps: [slack], linear: null }
    await cloudTriggerPeopleSearch(client, bot)('slack', 'Scout')
    await client.slackMembers('bot-1', 'Scout', 'T1')
    expect(paths).toEqual([
      '/v1/connector/bots/bot-1/slack/members?q=Scout&team=T1&includeBots=1',
      '/v1/connector/bots/bot-1/slack/members?q=Scout&team=T1'
    ])
  })
})
