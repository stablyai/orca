import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import type { Bot } from '#shared/bot-types'
import type { BotTeam } from '#shared/bots/sharing/bot-share-role'
import type { BotAccountShare, BotShare } from '#shared/bots/sharing/bot-team-shares'
import {
  UNREADABLE_ANSWER,
  type ConnectorResult
} from '../../connector-cloud/connector-cloud-request'
import { runWithActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../runtime/rpc/callers/rpc-caller-identity'
import { makeBot } from '../chats/bot-finished-chat-close.test-fixture'
import { BotShareRoles } from '../team-share/bot-share-roles'
import type { DispatchAsker } from '#shared/bots/access/bot-acts-for'
import type { BotMemoryAuthor } from '#shared/bots/soul-memory/bot-memory-history'
import { createBotMemoryRecord } from '../soul-memory/bot-memory-record'
import { BotSoulRecord, type BotSoulAuthor } from '../soul-memory/bot-soul-record'
import type { StoredWish } from '../wishes/bot-wish-store'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { BotWorkReports } from './bot-work-reports'
import { teamBotEvent } from './team-bot-changes'
import { TeamBotReports } from './team-bot-reports'

const OWNER = 'usr_maya'
const TEAM: BotTeam = {
  key: 'k1',
  orgId: 'org_acme',
  teamName: 'Acme',
  ownerId: OWNER,
  readAt: Date.now(),
  people: [{ accountId: 'usr_cleo', role: 'member' }]
}
const cleo: BotAccountShare = {
  kind: 'account',
  shareId: 'by-hand',
  accountId: 'usr_cleo',
  email: 'cleo@example.test',
  level: 'member',
  addedAt: 1
}
const joined: BotAccountShare = { ...cleo, acceptedAt: 2 }
const invite: BotShare = {
  kind: 'invite',
  shareId: 'by-hand',
  email: 'cleo@example.test',
  level: 'member',
  addedAt: 1
}
const fromTeam: BotAccountShare = { ...cleo, shareId: 'team-k1-usr_cleo', level: undefined }

const as = <T>(teammate: string | undefined, run: () => T): T =>
  runWithActiveRpcCaller(DESKTOP_RPC_CALLER, run, undefined, undefined, false, undefined, teammate)

const asAgent = <T>(run: () => T): T => runWithActiveRpcCaller(LOCAL_CLI_RPC_CALLER, run)

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-bot-reports-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const Sent = z.object({
  orgId: z.string(),
  bot: z.object({ id: z.string(), name: z.string() }),
  events: z.array(z.record(z.string(), z.unknown()))
})
const LINEAR = { workspaceId: 'W1', workspaceName: 'Payroll' }
const TAKEN: ConnectorResult<undefined> = { ok: true, value: undefined }

function serve(options: { on?: boolean; answer?: ConnectorResult<undefined> } = {}) {
  const sent: z.infer<typeof Sent>[] = []
  const taken: typeof sent = []
  const state = {
    account: OWNER,
    answer: options.answer ?? TAKEN,
    refuse: (_events: Record<string, unknown>[]) => false,
    gate: Promise.resolve()
  }
  const reports = new TeamBotReports({
    file: () => join(dir, 'team-bot-reports.json'),
    on: () => options.on ?? true,
    cloud: () => ({
      signedInAccount: () => state.account,
      call: async (_path: string, body: unknown) => {
        const request = Sent.parse(body)
        sent.push(request)
        await state.gate
        if (state.refuse(request.events)) {
          return { ...UNREADABLE_ANSWER, status: 400, error: 'invalid_request' }
        }
        taken.push(request)
        return state.answer
      }
    })
  })
  let bots: Pick<Bot, 'id' | 'name' | 'shares'>[] = [{ id: 'bot-1', name: 'Scout', shares: [] }]
  const roles = new BotShareRoles({
    file: () => join(dir, 'bot-share-roles.json'),
    bots: () => bots,
    changed: () => {},
    account: () => state.account,
    reports
  })
  const save = (before: BotShare[], after: BotShare[]) => roles.sharesSaved('bot-1', before, after)
  const lines = async () => {
    await reports.send()
    return sent
      .splice(0)
      .flatMap(({ events }) => events)
      .map(({ id: _id, at: _at, ...line }) => line)
  }
  return {
    reports,
    roles,
    sent,
    taken,
    state,
    save,
    lines,
    edited: (before: Bot, after: Bot, save = async () => {}) => roles.botSaved(before, after, save),
    shared: (shares: BotShare[]) => (bots = [{ id: 'bot-1', name: 'Scout', shares }]),
    gone: () => (bots = [])
  }
}

const on = () => new Map([['bot-1', TEAM]])
const off = () => new Map([['bot-1', null]])

describe('what a team’s audit log is told of its bots', () => {
  it('names who made each change, and never the owner for what another person did', async () => {
    const host = serve()
    await as(undefined, () => host.roles.saveTeams(on()))
    await host.lines()

    as('usr_admin', () => host.save([], [invite]))
    host.save([invite], [cleo])
    host.save([cleo], [joined])
    as(undefined, () => host.save([joined], [{ ...joined, level: 'admin' }]))
    as('usr_admin', () => host.save([joined], []))
    host.save([cleo], [{ ...cleo, declinedAt: 2 }])
    expect(await host.lines()).toEqual([
      { action: 'access_given', actor: 'usr_admin', byEmail: true, level: 'member' },
      { action: 'access_accepted', actor: 'usr_cleo' },
      { action: 'level_changed', actor: OWNER, person: 'usr_cleo', level: 'admin' },
      { action: 'access_removed', actor: 'usr_admin', person: 'usr_cleo' },
      { action: 'access_declined', actor: 'usr_cleo' }
    ])

    // Nor for who is signed in on the owner's computer now.
    host.state.account = 'usr_other'
    as(undefined, () => host.save([joined], []))
    host.state.account = OWNER
    expect(await host.lines()).toEqual([
      { action: 'access_removed', actor: 'usr_other', person: 'usr_cleo' }
    ])

    // Also where a call once started what now runs by itself.
    as(undefined, () => host.save([], [fromTeam]))
    as(undefined, () => host.save([fromTeam], []))
    as(undefined, () => host.save([{ ...fromTeam, acceptedAt: 2 }], []))
    expect(await host.lines()).toEqual([{ action: 'access_ended', actor: 'usr_cleo' }])
  })

  it('tells of nothing but a team’s bot, and last that it is the team’s no more', async () => {
    const host = serve()
    as(undefined, () => host.save([], [cleo]))
    host.shared([joined, { ...cleo, shareId: 'other', accountId: 'usr_ben', declinedAt: 1 }])
    await as(undefined, () => host.roles.saveTeams(on()))
    host.gone()
    await as(undefined, () =>
      host.roles.saveTeams(off(), undefined, { id: 'bot-1', name: 'Scout' })
    )
    as(undefined, () => host.save([cleo], []))
    await host.reports.send()
    expect(host.sent.map(({ orgId, bot }) => [orgId, bot])).toEqual(
      host.sent.map(() => ['org_acme', { id: 'bot-1', name: 'Scout' }])
    )
    expect(await host.lines()).toEqual([
      { action: 'shared_with_team', actor: OWNER, count: 1 },
      { action: 'deleted', actor: OWNER }
    ])
  })

  it('names the owner who left, where the sharing ended by itself', async () => {
    const host = serve()
    await host.roles.saveTeams(new Map([['bot-1', { ...TEAM, notOnItSince: 1 }]]))
    await host.lines()
    await host.roles.saveTeams(off())
    expect(await host.lines()).toEqual([{ action: 'unshared_with_team', actor: OWNER }])
  })

  it('keeps a line over a restart until the server has it, as the same line', async () => {
    const offline = serve({ answer: UNREADABLE_ANSWER })
    await as(undefined, () => offline.roles.saveTeams(on()))
    await vi.waitFor(() =>
      expect(readFileSync(join(dir, 'team-bot-reports.json'), 'utf8')).toContain('shared_with_team')
    )
    await offline.reports.send()
    offline.reports.stop()
    await offline.reports.settled()
    // Turned off while the file is read: it is not written.
    const file = () => statSync(join(dir, 'team-bot-reports.json')).ino
    const written = file()
    const options = { on: true }
    const turnedOff = serve(options)
    const sending = turnedOff.reports.send()
    options.on = false
    await sending
    await turnedOff.reports.settled()
    expect([file(), turnedOff.sent]).toEqual([written, []])
    const again = serve()
    again.state.account = 'usr_other'
    expect(await again.lines()).toEqual([])
    again.state.account = OWNER
    await again.reports.send()
    expect(again.sent[0]?.events).toEqual(offline.sent[0]?.events)
    await again.reports.send()
    expect(again.sent).toHaveLength(1)
  })

  it('gives up after 30 days, and says how many lines were lost', async () => {
    const host = serve({ answer: UNREADABLE_ANSWER })
    await as(undefined, () => host.roles.saveTeams(on()))
    as(undefined, () => host.save([], [invite]))
    await host.lines()
    host.state.answer = TAKEN
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 24 * 60 * 60 * 1000)
    expect(await host.lines()).toEqual([{ action: 'entries_lost', count: 2 }])
    vi.restoreAllMocks()
  })

  it('tells that somebody who had it through the team is a Member by hand now', async () => {
    const host = serve()
    await as(undefined, () => host.roles.saveTeams(on()))
    await host.lines()
    as(undefined, () => host.save([fromTeam], [{ ...fromTeam, level: 'member' }]))
    expect(await host.lines()).toEqual([
      { action: 'access_given', actor: OWNER, person: 'usr_cleo', level: 'member' }
    ])
  })

  it('gives up a line that can’t be read alone, and counts it', async () => {
    const line = (event: object) => ({
      account: OWNER,
      orgId: 'org_acme',
      bot: { id: 'bot-1', name: 'Scout' },
      event: { id: randomUUID(), at: Date.now(), action: 'access_given', actor: OWNER, ...event }
    })
    const lines = [line({}), line({ actor: 'maya' }), line({}), line({ level: 'admin' }), 'junk']
    writeFileSync(join(dir, 'team-bot-reports.json'), JSON.stringify({ v: 1, lines }))
    const host = serve()
    // Nor does a server that refuses all for one that it alone can't read.
    host.state.refuse = (events) => events.some(({ level }) => level === 'admin')
    // A restart before it is sent keeps the id of the line made for it, or it would count twice.
    const first = serve({ answer: UNREADABLE_ANSWER })
    await first.reports.send()
    first.reports.stop()
    await first.reports.settled()
    const sentFirst = first.sent.flatMap(({ events }) => events)
    await host.reports.send()
    expect(host.sent[0]?.events.map(({ id }) => id)).toEqual(sentFirst.map(({ id }) => id))
    const taken = host.taken.flatMap(({ events }) => events)
    expect(taken.map(({ action, count }) => [action, count])).toEqual([
      ['access_given', undefined],
      ['entries_lost', 1],
      ['access_given', undefined],
      ['entries_lost', 1]
    ])
  })

  it('never keeps more than its limit, nor calls lost what is on its way', async () => {
    const host = serve()
    const answered = Promise.withResolvers<void>()
    host.state.gate = answered.promise
    const add = (from: number) =>
      host.reports.add(
        Array.from({ length: 900 }, (_, at) => ({
          account: OWNER,
          orgId: 'org_acme',
          bot: { id: `bot-${(from + at) % 7}`, name: `Scout ${from + at}` },
          event: teamBotEvent({ action: 'access_given' }, Date.now())
        }))
      )
    add(0)
    await vi.waitFor(() => expect(host.sent).toHaveLength(1))
    add(900)
    await host.reports.settled()
    host.reports.stop()
    const file: unknown = JSON.parse(readFileSync(join(dir, 'team-bot-reports.json'), 'utf8'))
    const counts = z
      .object({ lines: z.array(z.object({ event: z.object({ count: z.number().optional() }) })) })
      .parse(file)
      .lines.map(({ event }) => event.count ?? 0)
    expect([counts.length, counts.filter(Boolean).length]).toEqual([1_000, 7])
    const lost = counts.reduce((sum, count) => sum + count, 0)
    expect(lost).toBe(1_800 - 993)
    answered.resolve()
    await host.reports.send()
    await host.reports.send()
    const events = host.taken.flatMap((request) => request.events)
    const given = events.filter(({ action }) => action === 'access_given').length
    expect([given, given + lost]).toEqual([993, 1_800])
  })

  it('says nothing of a bot that only moved, on either computer', async () => {
    const host = serve()
    await as(undefined, () => host.roles.saveTeams(on(), 'bot-1'))
    host.gone()
    await as(undefined, () => host.roles.saveTeams(off(), 'bot-1'))
    expect(await host.lines()).toEqual([])
  })

  it('says which app and which settings, never what they were set to', async () => {
    const host = serve()
    await as(undefined, () => host.roles.saveTeams(on()))
    await host.lines()
    const bot = { ...makeBot(), id: 'bot-1', name: 'Scout' }
    const slack = { appId: 'A1', teamId: 'T1' }
    const member = { id: 'U2', name: 'Cleo Hart', workspaceId: 'T1' }
    const connected = { ...bot, slack, members: [member], updatedAt: 2 }
    as('usr_admin', () => host.edited(bot, connected))
    asAgent(() => host.edited(connected, { ...connected, name: 'Payroll', paused: true }))
    as(undefined, () => host.edited({ ...connected, paused: true }, connected))
    host.edited(connected, { ...connected, members: [], linear: LINEAR })
    as(undefined, () => host.edited(connected, bot))
    // Of two workspaces one goes, and somebody of the other.
    const two = { ...connected, slackApps: [slack, { appId: 'A2', teamId: 'T2' }] }
    as(undefined, () => host.edited(two, { ...two, slackApps: [slack], members: [] }))
    const orgs = { ...bot, github: {}, members: [{ ...member, source: 'github' as const }] }
    as(undefined, () =>
      host.edited(orgs, { ...orgs, github: { removedInstallationIds: ['T2'] }, members: [] })
    )
    // Somebody of the one that goes, goes with it.
    as(undefined, () =>
      host.edited(orgs, { ...orgs, github: { removedInstallationIds: ['T1'] }, members: [] })
    )
    // What Orca keeps for itself is no setting.
    as(undefined, () => host.edited(bot, { ...bot, launchRevision: 3, sidebarOrder: 1 }))
    const moved = { from: 'claude', to: 'codex', at: 3, sessionId: 'chat' } as const
    const hold = { sessionId: 'chat', botAgent: 'claude', to: 'codex' } as const
    host.edited(bot, { ...bot, lastFallback: moved, fallbackHolds: [hold] })
    as(undefined, () => host.edited(bot, { ...bot, fallbackMode: 'shared' }))
    as(undefined, () => host.edited(bot, { ...bot, fallbackMode: 'off' }))
    // Nor is a change that did not reach the disk one.
    as(undefined, () =>
      host.edited(bot, { ...bot, paused: true }, () => Promise.reject(new Error('disk full')))
    )
    await host.reports.settled()
    expect(await host.lines()).toEqual([
      { action: 'app_connected', actor: 'usr_admin', app: 'slack' },
      { action: 'settings_changed', byAgent: true, settings: ['name', 'paused'] },
      { action: 'settings_changed', actor: OWNER, settings: ['resumed'] },
      { action: 'app_connected', app: 'linear' },
      { action: 'settings_changed', settings: ['who_can_ask'] },
      { action: 'app_removed', actor: OWNER, app: 'slack' },
      { action: 'app_removed', actor: OWNER, app: 'slack' },
      { action: 'settings_changed', actor: OWNER, settings: ['who_can_ask'] },
      { action: 'app_removed', actor: OWNER, app: 'github' },
      { action: 'settings_changed', actor: OWNER, settings: ['who_can_ask'] },
      { action: 'app_removed', actor: OWNER, app: 'github' },
      { action: 'settings_changed', actor: OWNER, settings: ['model'] }
    ])
  })

  it('names who had a bot change its soul or memory only where that is one person, and no words', async () => {
    const host = serve()
    await as(undefined, () => host.roles.saveTeams(on()))
    await host.lines()
    const lea = { source: 'slack', workspaceId: 'T1', role: 'member' } as const
    const cleoAsks = { ...lea, kind: 'person', userId: 'U1', viaAccount: 'usr_cleo' } as const
    const guest = { ...lea, kind: 'person', userId: 'U2' } as const
    let turn: { turnItemId: string; wrote: DispatchAsker[] } = { turnItemId: 't1', wrote: [] }
    const soul = new BotSoulRecord(localBotHomeFilesystem, () => undefined)
    const memory = createBotMemoryRecord(localBotHomeFilesystem)
    const work = new BotWorkReports(async () => turn, {
      list: () => [],
      shareRoles: host.roles,
      soul,
      memory
    })
    const audit = as('usr_admin', () => host.roles.auditOf('bot-1'))!
    const edit = async (after: string, by?: BotSoulAuthor) => {
      const before = 'Be kind.\nPayroll is secret.\n'
      soul.onChanged({ botId: 'bot-1', before, after, audit, ...(by ? { by } : {}) })
      await host.reports.settled()
      return host.lines()
    }
    const soulLine = { action: 'soul_changed', added: 2, removed: 1 }
    const chat = { kind: 'chat', sessionId: 's1', turnItemId: 't1' } as const
    const askedFor = async (...wrote: DispatchAsker[]) => {
      turn.wrote = wrote
      const [line] = await edit('Be kind.\nBe short.\nAsk.\n', chat)
      const { person, ...rest } = line ?? {}
      expect(rest).toEqual({ ...soulLine, byBot: true })
      return person
    }
    expect(await askedFor(cleoAsks)).toBe('usr_cleo')
    expect(await askedFor({ kind: 'owner' })).toBe(OWNER)
    // An Admin's work in the owner's chat counts as the owner's, and is not the owner's doing.
    expect(await askedFor({ kind: 'owner', as: cleoAsks })).toBe('usr_cleo')
    expect(await askedFor({ kind: 'owner', withOthers: true })).toBeUndefined()
    expect(await askedFor(cleoAsks, { kind: 'owner' })).toBeUndefined()
    expect(await askedFor(cleoAsks, guest)).toBeUndefined()
    expect(await askedFor(cleoAsks, { kind: 'unknown' })).toBeUndefined()
    // Somebody else's turn has started since.
    turn = { turnItemId: 't2', wrote: [] }
    expect(await askedFor(cleoAsks)).toBeUndefined()
    expect(await edit('Be kind.\n')).toEqual([{ ...soulLine, added: 0 }])
    expect(await edit('Be kind.\n', { kind: 'editor' })).toEqual([
      { ...soulLine, added: 0, actor: 'usr_admin' }
    ])
    expect(await edit('Be kind.\n', { kind: 'wish' })).toEqual([])

    const fact = { added: [{ line: '- Payroll is on Friday', after: null }], removed: [] }
    const learnt = async (by: BotMemoryAuthor, item?: string) => {
      memory.noted('bot-1', by, fact, item)
      await host.reports.settled()
      return host.lines()
    }
    const memoryLine = { action: 'memory_changed', added: 1, removed: 0 }
    const inChat = { kind: 'chat', sessionId: 's1', source: 'Cleo' } as const
    expect(await learnt(inChat, 't2')).toEqual([{ ...memoryLine, byBot: true, person: 'usr_cleo' }])
    expect(await learnt(inChat)).toEqual([memoryLine])
    // Its own command, whose turn may be over by now.
    expect(await learnt({ kind: 'bot', sessionId: 's1' })).toEqual([{ ...memoryLine, byBot: true }])
    expect(await learnt({ kind: 'kept', sessionId: 's1' })).toEqual([])

    const wish: StoredWish = {
      id: 'w1',
      botId: 'bot-1',
      chatId: 's1',
      file: 'memory',
      edits: [],
      title: 'Payroll',
      why: 'Payroll moved',
      date: '2027-01-02',
      createdAt: 1,
      askedBy: 'Cleo',
      people: [{ ...cleoAsks, asked: true }, guest],
      decided: { how: 'yes', by: null, at: 2, text: { before: 'a\n', after: 'a\nb\n' } }
    }
    // Found out later, in somebody else's call.
    as(undefined, () => work.wishDecided(wish, audit))
    const alsoUnknown = [...wish.people, { kind: 'unknown' } as const]
    work.wishDecided({ ...wish, people: alsoUnknown }, audit)
    // Answered before the bot was on this team.
    work.wishDecided(wish, undefined)
    work.wishDecided(wish, { ...audit, team: 'k0' })
    await host.reports.settled()
    const approved = { action: 'request_approved', file: 'memory', actor: 'usr_admin' }
    expect(await host.lines()).toEqual([
      { ...approved, person: 'usr_cleo', added: 1, removed: 0 },
      { ...approved, added: 1, removed: 0 }
    ])
  })

  it('makes nothing while team bots are off', async () => {
    const host = serve({ on: false })
    await as(undefined, () => host.roles.saveTeams(on()))
    as(undefined, () => host.save([], [cleo]))
    expect(await host.lines()).toEqual([])
  })
})
