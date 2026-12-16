import { describe, expect, it } from 'vitest'
import { newChatPermissionMode } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import { resolveAutomationRunTarget } from './ownership/run-target-resolution'
import { latestAutomationEvent } from './automation-trigger-runs'

const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Ops',
    hostId: 'local',
    folder: 'ops',
    folderWorkspaceId: 'fw-ops',
    agent: 'antigravity',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-home',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Daily maintenance',
    prompt: 'Clean temporary caches.',
    precheck: null,
    agentId: 'antigravity',
    bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' },
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'folder:fw-ops',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: SCHEDULED_AT,
    enabled: true,
    nextRunAt: SCHEDULED_AT,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeStore(bot: Bot): Parameters<typeof resolveAutomationRunTarget>[0] {
  const store = {
    getSettings: () => ({ botsEnabled: true }),
    getBots: () => [bot],
    getFolderWorkspaces: () => [{ id: 'fw-ops', folderPath: '/tmp/bots/ops' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal in-memory store stub covering bot run target fields only.
  return store as unknown as Parameters<typeof resolveAutomationRunTarget>[0]
}

describe('bot-automation-permission-launch', () => {
  it('overrides permissionMode only on the run bot copy for scheduled agy runs without mutating the stored bot', () => {
    const storedBot = makeBot({ agent: 'antigravity', permissionMode: 'ask' })
    const result = resolveAutomationRunTarget(makeStore(storedBot), makeAutomation())

    expect(result.ok).toBe(true)
    if (result.ok && 'bot' in result) {
      expect(result.bot.permissionMode).toBe('full-access')
      expect(result.bot).not.toBe(storedBot)
    }
    expect(storedBot.permissionMode).toBe('ask')
  })

  it('refuses to launch when pi/aug has a restrictive or invalid permission override', () => {
    const piBot = makeBot({ agent: 'pi', permissionMode: undefined })
    const restricted = resolveAutomationRunTarget(
      makeStore(piBot),
      makeAutomation({
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'ask' }
      })
    )
    expect(restricted).toMatchObject({
      ok: false,
      errorCode: 'botPermissionModeUnsupportedByAgent',
      errorParams: { mode: 'ask', agent: 'pi' }
    })

    const augBot = makeBot({ agent: 'aug', permissionMode: undefined })
    const invalid = resolveAutomationRunTarget(
      makeStore(augBot),
      makeAutomation({
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: null }
      })
    )
    expect(invalid).toMatchObject({
      ok: false,
      errorCode: 'botPermissionModeInvalid',
      errorParams: { agent: 'aug' }
    })
  })

  it('refuses stored ineligible automations carrying a permissionMode key, including explicit unknown runsIn, while keeping unprotected baselines', () => {
    const storedBot = makeBot()
    // Omitted runsIn is eligible and launches with override.
    const omittedRunsIn = resolveAutomationRunTarget(
      makeStore(storedBot),
      makeAutomation({
        bot: {
          botId: 'bot-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates legacy stored target with omitted runsIn.
          runsIn: undefined as unknown as 'new',
          resultsTo: 'chat',
          permissionMode: 'full-access'
        }
      })
    )
    expect(omittedRunsIn.ok).toBe(true)
    if (omittedRunsIn.ok && 'bot' in omittedRunsIn) {
      expect(omittedRunsIn.bot.permissionMode).toBe('full-access')
    }

    for (const automation of [
      makeAutomation({ on: [{ id: 'e1', source: 'slack', event: 'message' }] }),
      makeAutomation({ once: { by: SCHEDULED_AT + 1000 } }),
      makeAutomation({
        bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat', permissionMode: 'full-access' }
      }),
      makeAutomation({
        bot: {
          botId: 'bot-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates corrupted empty runsIn carrying full-access.
          runsIn: '' as unknown as 'new',
          resultsTo: 'chat',
          permissionMode: 'full-access'
        }
      }),
      makeAutomation({
        bot: {
          botId: 'bot-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates unknown runsIn carrying full-access.
          runsIn: 'legacy' as unknown as 'new',
          resultsTo: 'chat',
          permissionMode: 'full-access'
        }
      })
    ]) {
      expect(resolveAutomationRunTarget(makeStore(storedBot), automation)).toMatchObject({
        ok: false,
        errorCode: 'botPermissionModeIneligible'
      })
    }

    // Unprotected automations without permissionMode keep baseline agent, runsIn, and approval mode even for anomalous runsIn with agentSetup: pi.
    const claudeBot = makeBot({ agent: 'claude', permissionMode: 'ask' })
    for (const legacyRunsIn of ['legacy', '', null] as const) {
      for (const on of [
        undefined,
        [{ id: 'e1', source: 'slack' as const, event: 'message' as const }]
      ]) {
        const rawBot: unknown = {
          botId: 'bot-1',
          runsIn: legacyRunsIn,
          resultsTo: 'chat',
          agentSetup: { agent: 'pi' }
        }
        const unprotectedLegacy = resolveAutomationRunTarget(
          makeStore(claudeBot),
          makeAutomation({
            ...(on ? { on } : {}),
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates unprotected legacy runsIn record with agentSetup.
            bot: rawBot as Automation['bot']
          })
        )
        expect(unprotectedLegacy.ok).toBe(true)
        if (unprotectedLegacy.ok && 'bot' in unprotectedLegacy) {
          expect(unprotectedLegacy.bot.agent).toBe('claude')
          expect(unprotectedLegacy.bot.permissionMode).toBe('ask')
          expect(unprotectedLegacy.runsIn).toBe(legacyRunsIn)
          expect(
            newChatPermissionMode(unprotectedLegacy.bot.agent, unprotectedLegacy.bot.permissionMode)
          ).toBe('ask')
        }
      }
    }
  })

  it('never replays a historical event when on is an empty array', () => {
    const automation = makeAutomation({ on: [] })
    const rawStore = {
      listAutomationRuns: () => [
        {
          event: {
            source: 'slack' as const,
            event: 'slack.message',
            key: 'k1',
            occurredAt: SCHEDULED_AT - 1000,
            text: 'stale untrusted event'
          }
        }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stubs only listAutomationRuns for latestAutomationEvent.
    const store = rawStore as unknown as Parameters<typeof latestAutomationEvent>[0]

    expect(latestAutomationEvent(store, automation)).toBeUndefined()
  })
})
