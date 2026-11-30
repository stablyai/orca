import { describe, expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../shared/automation-event-triggers'
import {
  assertCloudTakesTriggers,
  CI_FINISHED_TRIGGERS_UNSUPPORTED,
  EXCEPT_TRIGGERS_UNSUPPORTED,
  withTriggerPeople
} from './bot-trigger-people'

const ALL = { own: true, github2: true, workflows: true, ciFinished: true, except: true }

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
})
