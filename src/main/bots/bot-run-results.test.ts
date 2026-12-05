import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorBotPostBody } from '../connector-cloud/connector-replies'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {} as BotRunDeliveryDependencies,
      {
        ended: { unavailable: 'shared' }
      } as BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1
    } as AutomationRun
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { automationRuns: [run, other] } as PersistedState,
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})

describe('a result posted in a Discord channel', () => {
  const GUILD = { guildId: '111', guildName: 'Team', channels: [{ id: '222', name: 'reports' }] }
  const PLACE = { discordChannel: '222', ref: 'discord:111:222', label: 'Team › #reports' }

  function delivery(options: { message?: string; bot?: Partial<Bot>; takesDiscord?: boolean }): {
    deps: BotRunDeliveryDependencies
    posts: ConnectorBotPostBody[]
    notes: string[]
  } {
    const posts: ConnectorBotPostBody[] = []
    const notes: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a posted result reads only these.
    const deps = {
      cloudSignedOut: () => false,
      cloudTakesDiscord: () => options.takesDiscord ?? true,
      turnForOf: async () => 'owner',
      postAsBot: async (_bot: Bot, body: ConnectorBotPostBody) => {
        posts.push(body)
        return { ok: true, value: undefined }
      },
      noteToRun: async (_sessionId: string, _noteId: string, text: string) => {
        notes.push(text)
      }
    } as unknown as BotRunDeliveryDependencies
    return { deps, posts, notes }
  }

  const run = (deps: BotRunDeliveryDependencies, message: string, bot: Partial<Bot> = {}) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a posted result reads only these.
    const result = {
      automation: { id: 'a-1', name: 'Daily report', dtstart: 1 },
      run: { id: 'r-1', trigger: 'scheduled' },
      bot: { id: 'b-1', name: 'Scout', discord: { applicationId: '9', guilds: [GUILD] }, ...bot },
      target: { runsIn: 'new', resultsTo: PLACE },
      sessionId: 's-1',
      ended: { outcome: 'success', message }
    } as unknown as BotRunResult
    return deliverBotRunResult(deps, result)
  }

  it('posts by the channel’s ref, as the run’s turn', async () => {
    const { deps, posts } = delivery({})
    const completion = await run(deps, 'All green.')
    expect(completion.error).toBeUndefined()
    expect(posts).toEqual([
      { postId: 'r-1', ref: 'discord:111:222', text: 'All green.', turnFor: 'owner' }
    ])
  })

  it('posts nothing for a silent run', async () => {
    const { deps, posts } = delivery({})
    const completion = await run(deps, 'NO_REPLY')
    expect(completion).toMatchObject({ status: 'completed', outputSnapshot: null })
    expect(posts).toEqual([])
  })

  it.each([
    ['its Discord bot was removed', { discord: undefined }, 'has no Discord bot now'],
    [
      'it left the server',
      { discord: { applicationId: '9', guilds: [] } },
      'is no longer in that server'
    ],
    [
      'the channel left its limits',
      {
        discord: { applicationId: '9', guilds: [{ ...GUILD, channels: [{ id: '3', name: 'x' }] }] }
      },
      'no longer answers in that channel'
    ]
  ])('stops posting once %s, and says so in the run', async (_case, bot, words) => {
    const { deps, posts, notes } = delivery({})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case is a partial bot record.
    const completion = await run(deps, 'All green.', bot as Partial<Bot>)
    expect(posts).toEqual([])
    expect(completion.error).toContain(words)
    expect(notes).toEqual([completion.error])
  })

  it('posts nothing to a cloud that doesn’t post in Discord', async () => {
    const { deps, posts } = delivery({ takesDiscord: false })
    const completion = await run(deps, 'All green.')
    expect(posts).toEqual([])
    expect(completion.error).toContain("doesn't post in Discord")
  })
})
