import { describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { webhookRuleId } from '../../shared/connector-webhook-contract'
import { recordRemoteAutomationSavedCard } from './automation-remote-saved-card'

const HOOK = 'wh_RemoteCard001'

function makeAutomation(): Parameters<typeof recordRemoteAutomationSavedCard>[2] {
  return {
    id: 'auto-remote-1',
    name: 'Alert Triage Hook',
    workspaceId: null,
    rrule: EVENT_ONLY_SCHEDULE.rrule,
    dtstart: EVENT_ONLY_SCHEDULE.dtstart,
    enabled: true,
    nextRunAt: 0,
    updatedAt: 2000,
    on: [{ id: webhookRuleId(HOOK), source: 'webhook', event: 'call', rev: 1 }],
    bot: { botId: 'bot-alert', runsIn: 'new', resultsTo: 'chat' }
  }
}

describe('recordRemoteAutomationSavedCard', () => {
  it('records the automation card locally with remote host metadata when run from a chat', async () => {
    const localCalls: { method: string; params: unknown }[] = []
    await recordRemoteAutomationSavedCard(
      {
        isRemote: true,
        userDataPath: '/tmp/orca-test',
        environmentSelector: 'orca-ha',
        call: vi.fn(async (method: string) => ({
          id: 'rpc-1',
          ok: true as const,
          result:
            method === 'runtime.status'
              ? { hostDescriptor: { installationId: 'inst-orca-ha' } }
              : {}
        })) as never
      },
      'created',
      makeAutomation(),
      { botName: 'Alert Triage' },
      {
        readCallerSessionId: () => 'session-mac-studio',
        resolveSavedEnvironment: vi.fn(async () => ({
          id: 'env-orca-ha',
          name: 'orca-ha'
        })) as never,
        createLocalClient: () => ({
          call: vi.fn(async (method: string, params: unknown) => {
            localCalls.push({ method, params })
            return { id: 'rpc-local', ok: true as const, result: { recorded: true } }
          }) as never
        })
      }
    )

    expect(localCalls).toHaveLength(1)
    expect(localCalls[0]).toEqual({
      method: 'automation.recordSavedCard',
      params: expect.objectContaining({
        callerSessionId: 'session-mac-studio',
        change: 'created',
        resultsTo: 'chat',
        host: {
          environmentId: 'env-orca-ha',
          installationId: 'inst-orca-ha',
          label: 'orca-ha',
          botName: 'Alert Triage'
        },
        automation: expect.objectContaining({
          id: 'auto-remote-1',
          name: 'Alert Triage Hook',
          bot: { botId: 'bot-alert' }
        })
      })
    })
  })

  it('does nothing for local saves and never throws when the local runtime is unavailable', async () => {
    const createLocalClient = vi.fn()
    await recordRemoteAutomationSavedCard(
      {
        isRemote: false,
        userDataPath: '/tmp/orca-test',
        environmentSelector: null,
        call: vi.fn() as never
      },
      'created',
      makeAutomation(),
      { botName: 'Alert Triage' },
      { readCallerSessionId: () => 'session-mac-studio', createLocalClient }
    )
    expect(createLocalClient).not.toHaveBeenCalled()

    await expect(
      recordRemoteAutomationSavedCard(
        {
          isRemote: true,
          userDataPath: '/tmp/orca-test',
          environmentSelector: 'orca-ha',
          call: vi.fn(async () => {
            throw new Error('offline')
          }) as never
        },
        'created',
        makeAutomation(),
        { botName: 'Alert Triage' },
        {
          readCallerSessionId: () => 'session-mac-studio',
          resolveSavedEnvironment: vi.fn(async () => {
            throw new Error('not found')
          }) as never,
          createLocalClient: () => ({
            call: vi.fn(async () => {
              throw new Error('local runtime down')
            }) as never
          })
        }
      )
    ).resolves.toBeUndefined()
  })
})
