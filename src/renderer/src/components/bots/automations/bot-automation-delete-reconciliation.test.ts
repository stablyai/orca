// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { withoutHiddenAutomations } from './bot-automation-delete-hides'
import type { BotSessionActivityRow } from '#shared/bots/work/bot-activity-model'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  refreshRuntimeEnvironmentCatalog,
  setRuntimeEnvironmentCatalogRefresher
} from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  replaceRuntimeEnvironmentRevisions,
  snapshotRuntimeEnvironmentRegistrations
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import * as registry from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { createBotHostRead } from '../hosts/bot-host-read-store'
import { NO_ACTIVITY, type BotActivityWithAuthority } from '../work/use-bot-activity'
import {
  useBotAutomationDelete,
  type BotAutomationDeleteAdmission
} from './use-bot-automation-delete'

type BotRunRow = Extract<BotSessionActivityRow, { kind: 'run' }>

const bot: BotRef = { hostId: 'runtime:paired', id: 'bot' }
const old: BotActivityWithAuthority = {
  authority: { kind: 'environment', environmentId: 'paired', pairingRevision: 11 },
  activity: {
    ...NO_ACTIVITY,
    automations: [
      {
        key: 'digest',
        failing: false,
        automation: {
          id: 'digest',
          name: 'Digest',
          enabled: true,
          nextRunAt: 100,
          updatedAt: 1,
          dtstart: 0,
          rrule: 'FREQ=DAILY',
          workspaceId: null
        }
      }
    ]
  }
}
const bothListed: BotActivityWithAuthority = {
  ...old,
  activity: {
    ...old.activity,
    automations: [
      ...old.activity.automations,
      {
        ...old.activity.automations[0],
        key: 'second',
        automation: { ...old.activity.automations[0].automation, id: 'second', name: 'Second' }
      }
    ]
  }
}
/** Publishes a revision and returns the sample a refresher takes in its publishing turn. */
const revision = (pairingRevision: number) => {
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 1, pairingRevision }])
  return snapshotRuntimeEnvironmentRegistrations(['paired'])
}
let clock = 0

/** The host's refusal of a request sent under a superseded pairing (main's revision guard). */
const runtimeEnvironmentChangedFailure = (
  { runtimeId }: { runtimeId: string },
  method: string,
  pairingChanged = false
) => ({
  id: method,
  ok: false,
  error: {
    code: 'runtime_environment_changed',
    message: `Runtime environment ${pairingChanged ? 'pairing' : 'identity'} changed; refresh and try again`
  },
  _meta: { runtimeId }
})

beforeEach(() => {
  clock = 0
  revision(11)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  setRuntimeEnvironmentCatalogRefresher(null)
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function scenario(
  options: {
    warm?: boolean
    holdActivity?: boolean
    identity?: boolean
    predecessor?: boolean
    pairingRevision?: number
    list?: () => Promise<PublicKnownRuntimeEnvironment[]>
  } = {}
) {
  const oldRevision = options.pairingRevision ?? 11
  const listed: BotActivityWithAuthority = {
    ...bothListed,
    authority: { kind: 'environment', environmentId: 'paired', pairingRevision: oldRevision }
  }
  if (options.warm) {
    markRuntimeEnvironmentCompatible('paired')
  }
  const calls: [string, number | undefined][] = []
  const activityReplies: (() => void)[] = []
  const recoveryDeadlines: number[] = []
  let refused = false
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      list: options.list,
      call: async ({
        method,
        expectedEnvironmentPairingRevision: expected
      }: {
        method: string
        expectedEnvironmentPairingRevision?: number
      }) => {
        calls.push([method, expected])
        if (
          expected === oldRevision &&
          !(options.predecessor && method === 'bots.activity') &&
          (!options.identity || (!refused && method !== 'bots.activity'))
        ) {
          refused = true
          return runtimeEnvironmentChangedFailure(
            { runtimeId: 'replacement' },
            method,
            !options.identity
          )
        }
        if (method === 'status.get') {
          return { ok: true, result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION } }
        }
        const reply = { ok: true, result: { activity: NO_ACTIVITY } }
        return options.holdActivity
          ? new Promise((resolve) => activityReplies.push(() => resolve(reply)))
          : reply
      }
    }
  })
  const read = createBotHostRead(
    'bots.activity',
    (result: { activity: typeof NO_ACTIVITY }, authority) => ({
      activity: result.activity,
      authority
    }),
    'read failed',
    ['automations']
  )
  const close = read.subscribe(bot, () => {})
  function openOwner() {
    const { result, unmount } = renderHook(() =>
      useBotAutomationDelete(
        bot,
        {
          read: listed,
          currentRead: () => read.snapshot(botRefKey(bot)) ?? listed,
          refresh: () => read.request(bot),
          refreshSettled: (deadline, canStart) => {
            recoveryDeadlines.push(deadline)
            return read.requestSettled(bot, deadline, canStart)
          }
        },
        false
      )
    )
    return {
      unmount,
      admit: async (id = 'digest'): Promise<BotAutomationDeleteAdmission> => {
        const admissions: BotAutomationDeleteAdmission[] = []
        await act(async () => {
          const admission = result.current.admit({
            id,
            name: 'Digest',
            authority: listed.authority,
            botKey: result.current.botKey,
            generation: result.current.generation,
            admittedAsTrouble: false
          })
          if (admission) {
            admissions.push(admission)
          }
        })
        expect(admissions).toHaveLength(1)
        return admissions[0]
      }
    }
  }
  return {
    ...openOwner(),
    openOwner,
    calls,
    recoveryDeadlines,
    close,
    activityReplies,
    request: () => read.request(bot)
  }
}

function advance(ms: number): void {
  clock += ms
  vi.advanceTimersByTime(ms)
}

function watchCatalogSubscribers(): Set<() => void> {
  const subscribers = new Set<() => void>()
  const subscribe = registry.onRuntimeEnvironmentRevisionsPublished
  vi.spyOn(registry, 'onRuntimeEnvironmentRevisionsPublished').mockImplementation((listener) => {
    subscribers.add(listener)
    const dispose = subscribe(listener)
    return () => {
      subscribers.delete(listener)
      dispose()
    }
  })
  return subscribers
}

describe('reconciling a resolved pairing refusal', () => {
  it.each([
    {
      warm: false,
      first: 'status.get',
      followUp: [
        ['status.get', 22],
        ['bots.activity', 22]
      ]
    },
    { warm: true, first: 'automation.delete', followUp: [['bots.activity', 22]] }
  ])(
    'waits for catalog publication before rereading Activity ($first)',
    async ({ warm, first, followUp }) => {
      let publish = (): void => {}
      setRuntimeEnvironmentCatalogRefresher(
        () =>
          new Promise((resolve) => {
            publish = () => {
              resolve(revision(22))
            }
          })
      )
      const view = scenario({ warm })
      const admission = await view.admit()
      expect(view.calls).toEqual([[first, 11]])
      await act(async () => publish())
      // The new host omits the id, but cannot establish what happened on the former host.
      await expect(admission.settled).resolves.toBe('uncertain')
      expect(view.calls).toEqual([[first, 11], ...followUp])
      view.close()
    }
  )

  it('requires a post-rejection success when a pre-existing read republishes the same revision', async () => {
    let finishOlder = (): void => {}
    let finishFresh = (): void => {}
    let reads = 0
    setRuntimeEnvironmentCatalogRefresher(
      () =>
        new Promise((resolve) => {
          reads += 1
          if (reads === 1) {
            finishOlder = () => resolve(revision(11))
          } else {
            finishFresh = () => resolve(revision(11))
          }
        })
    )
    const older = refreshRuntimeEnvironmentCatalog()
    const view = scenario({ warm: true, identity: true })
    const admission = await view.admit()
    await act(async () => {
      finishOlder()
    })
    await older
    expect(reads).toBe(2)
    expect(view.calls).toEqual([['automation.delete', 11]])
    await act(async () => {
      finishFresh()
    })
    await expect(admission.settled).resolves.toBe('omitted')
    expect(view.calls).toEqual([
      ['automation.delete', 11],
      ['bots.activity', 11]
    ])
    view.close()
  })

  it.each(['failed', 'unavailable', 'timeout', 'removed'] as const)(
    'does not read the same revision after an identity refusal with a %s catalog',
    async (kind) => {
      const subscribers = watchCatalogSubscribers()
      let release = (): void => {}
      if (kind !== 'unavailable') {
        setRuntimeEnvironmentCatalogRefresher(async () => {
          if (kind === 'failed') {
            throw new Error('catalog unavailable')
          }
          if (kind === 'removed') {
            replaceRuntimeEnvironmentRevisions([])
          }
          if (kind === 'timeout') {
            await new Promise<void>((resolve) => {
              release = resolve
            })
          }
          return new Map()
        })
      }
      const view = scenario({ warm: true, identity: true })
      const admission = await view.admit()
      const outcomes: string[] = []
      void admission.settled.then((outcome) => outcomes.push(outcome))
      if (kind === 'timeout') {
        expect(subscribers.size).toBe(1)
        await act(async () => advance(14_999))
        expect(outcomes).toEqual([])
        await act(async () => advance(1))
        expect(outcomes).toEqual(['uncertain'])
      }
      await expect(admission.settled).resolves.toBe('uncertain')
      expect(subscribers.size).toBe(0)
      expect(view.calls).toEqual([['automation.delete', 11]])
      await act(async () => {
        revision(22)
        release()
      })
      expect(view.calls).toEqual([['automation.delete', 11]])
      view.close()
    }
  )
})

it('drops a deleted automation’s runs from the day’s list and totals, even runs cut from it', () => {
  const run = (automationId: string): BotRunRow => ({
    kind: 'run',
    key: `run:${automationId}`,
    automationId,
    automationName: automationId,
    runId: automationId,
    status: 'completed',
    sessionId: null,
    dot: 'done',
    at: 1
  })
  const shown = withoutHiddenAutomations(
    {
      automations: [],
      completed: [run('gone'), run('kept')],
      inProgress: [run('gone')],
      daily: {
        done: 25,
        failed: 2,
        byAutomation: { gone: { done: 22, failed: 1 }, kept: { done: 1, failed: 0 } }
      }
    },
    new Set(['gone'])
  )
  expect(shown.completed).toEqual([run('kept')])
  expect(shown.inProgress).toEqual([])
  expect(shown.daily).toMatchObject({ done: 3, failed: 1 })
})
