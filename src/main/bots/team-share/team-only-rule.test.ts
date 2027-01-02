// A team that only shares bots with its members, over what the sign-in service answers. What this catches
// is somebody outside keeping or getting a bot, and somebody on the team losing one.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import {
  botShareUsable,
  setBotShareOutside,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import { makeTestBot } from '../core/bot.test-fixture'
import { BotShareRoles } from './bot-share-roles'
import { BotTeamEveryone } from './bot-team-everyone'
import { teamShareId, withTeamOffers } from './team-offers'

const SEEN = { orgId: 'acme', ownerId: 'acct-maya' }
const member = (name: string, role = 'member') => ({
  userId: `acct-${name}`,
  email: `${name}@acme.example`,
  displayName: name,
  role
})
const MAYA = member('maya', 'owner')
const listOf = (...members: unknown[]) => ({ status: 200, body: { teamPlan: true, members } })
const DOWN = { status: 503, body: null }
const byHand = (name: string): BotAccountShare => ({
  kind: 'account',
  shareId: `hand-${name}`,
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  addedAt: 1,
  level: 'admin'
})

let folder: string
let clock: number
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'team-only-'))
  clock = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  setBotShareOutside(null)
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

const usable = (bots: Bot[]) =>
  (bots[0]!.shares ?? []).filter(botShareUsable).map((share) => share.email.split('@')[0]!)

function rig(shares: BotShare[] = []) {
  const state: {
    bots: Bot[]
    answer: { status: number; body: unknown }
    teamOnly: string[] | null
    /** What the rules are once they are asked for again. */
    teamOnlySoon?: string[]
    told: string[][]
    closed: string[]
    asked: number
  } = {
    bots: [makeTestBot({ id: 'scout', shares })],
    answer: listOf(MAYA),
    teamOnly: [],
    told: [],
    closed: [],
    asked: 0
  }
  const start = () => {
    const roles = new BotShareRoles({
      file: () => join(folder, 'roles.json'),
      bots: () => state.bots,
      changed: () => void state.told.push(usable(state.bots)),
      account: () => SEEN.ownerId
    })
    roles.onAccessChanged((people) =>
      state.closed.push(...people.flatMap(({ accountId }) => accountId.slice(5) || []))
    )
    const records = {
      list: () => state.bots,
      update: async (id: string, edit: unknown) => {
        const saved = state.bots.find((bot) => bot.id === id)!
        const next = { ...saved, ...(typeof edit === 'function' ? edit(saved) : edit) }
        state.bots = [next]
        return next
      },
      shareRoles: roles
    }
    const everyone = new BotTeamEveryone({
      records,
      activeTeam: () => ({ ...SEEN, teamName: 'Acme' }),
      ask: async () => {
        state.asked++
        return state.answer
      },
      account: () => SEEN.ownerId,
      endShare: async () => {},
      sharingOn: () => true,
      rules: {
        membersFile: () => join(folder, 'members.json'),
        teamOnly: () => state.teamOnly?.map((orgId) => ({ ...SEEN, orgId })) ?? null,
        refresh: async () => {
          state.teamOnly = state.teamOnlySoon ?? state.teamOnly
          return state.teamOnlySoon !== undefined
        }
      }
    })
    const access = (name: string) => roles.accessOf({ botId: 'scout', accountId: `acct-${name}` })
    const offered = () =>
      (withTeamOffers(state.bots, (id) => roles.offeringTeam(id))[0]!.shares ?? []).filter(
        (share) => !state.bots[0]!.shares?.includes(share)
      )
    const accept = (name: string) =>
      everyone.answered({
        botId: 'scout',
        accountId: `acct-${name}`,
        shareId: teamShareId(roles.teamOf('scout')!, `acct-${name}`)
      })
    return { everyone, access, offered, accept }
  }
  const later = () => {
    clock += 5 * 60_000
  }
  return { state, start, later }
}

describe('a team that only shares bots with its members', () => {
  const invite = (name: string): BotShare => ({
    kind: 'invite',
    shareId: `invite-${name}`,
    email: `${name}@acme.example`,
    addedAt: 1
  })
  it('stops whoever is outside, keeps what it knew while the team can’t be read, and gives it back', async () => {
    const { state, start, later } = rig([
      byHand('ben'),
      byHand('zoe'),
      invite('nia'),
      invite('tom')
    ])
    const first = start()
    // Nia is on the team and never signed in to Orca.
    state.answer = listOf(MAYA, member('ben'), { ...member('nia'), userId: null })
    await first.everyone.sync()
    expect([state.asked, usable(state.bots)]).toEqual([0, ['ben', 'zoe', 'nia', 'tom']])

    state.teamOnly = ['acme']
    state.answer = DOWN
    await first.everyone.sync()
    expect(usable(state.bots)).toEqual(['ben', 'zoe', 'nia', 'tom'])
    await expect(first.everyone.assertInside([{ email: 'ben@acme.example' }])).rejects.toThrow(
      'Couldn’t read who is on the team'
    )

    later()
    const members = [MAYA, member('ben'), { ...member('nia'), userId: null }]
    // The rule asks nothing of the plan, which Orca Cloud may leave out.
    state.answer = { status: 200, body: { members } }
    await first.everyone.sync()
    expect(usable(state.bots)).toEqual(['ben', 'nia'])
    expect([first.access('ben'), first.access('zoe')]).toEqual(['full', 'none'])
    // Orca Cloud hears the shorter list, and only who is outside is cut off.
    expect([state.told, state.closed]).toEqual([[['ben', 'nia']], ['zoe']])

    // After a restart offline, before anything is read, and while the rules aren't known.
    later()
    state.answer = DOWN
    const second = start()
    expect(usable(state.bots)).toEqual(['ben', 'nia'])
    await second.everyone.sync()
    state.teamOnly = null
    await second.everyone.sync()
    expect(usable(state.bots)).toEqual(['ben', 'nia'])

    later()
    state.teamOnly = ['acme']
    state.answer = listOf(MAYA, member('zoe'))
    await second.everyone.sync()
    expect(usable(state.bots)).toEqual(['zoe'])
    state.teamOnly = []
    await second.everyone.sync()
    expect(usable(state.bots)).toEqual(['ben', 'zoe', 'nia', 'tom'])
    expect(state.told.at(-1)).toEqual(['ben', 'zoe', 'nia', 'tom'])
    expect(JSON.stringify(state.bots)).not.toContain('outside')
  })

  it('refuses somebody new outside, by the last list it read', async () => {
    const { state, start, later } = rig()
    const { everyone } = start()
    state.teamOnly = ['acme']
    state.answer = listOf(MAYA, member('ben'))
    const ask = (name: string) => everyone.assertInside([{ email: `${name}@acme.example` }])
    await ask('ben')
    await expect(ask('zoe')).rejects.toThrow('only shares bots with its members')
    later()
    state.answer = DOWN
    await ask('ben')
    await expect(ask('zoe')).rejects.toThrow('only shares bots with its members')
    state.teamOnly = []
    await ask('zoe')
  })

  it('asks again at once after a failed read, and nothing while no bot is shared', async () => {
    const { state, start } = rig()
    const { everyone } = start()
    state.teamOnly = ['acme']
    await everyone.sync()
    expect(state.asked).toBe(0)
    const ask = () => everyone.assertInside([{ email: 'ben@acme.example' }])
    state.answer = DOWN
    await expect(ask()).rejects.toThrow('Couldn’t read who is on the team')
    state.answer = listOf(MAYA, member('ben'))
    await ask()
    expect(state.asked).toBe(2)
  })

  it('holds a new rule as soon as the owner opens Share', async () => {
    const { state, start } = rig([byHand('ben'), byHand('zoe')])
    const { everyone } = start()
    state.answer = listOf(MAYA, member('ben'))
    // No answer yet: the next look asks again.
    await everyone.view('scout', true)
    state.teamOnlySoon = ['acme']
    await everyone.view('scout', false)
    expect(usable(state.bots)).toEqual(['ben', 'zoe'])
    await everyone.view('scout', true)
    expect(usable(state.bots)).toEqual(['ben'])
  })

  it('offers a bot to nobody of one team who is outside the other', async () => {
    const { state, start } = rig()
    const { everyone, offered, access, accept } = start()
    state.answer = listOf(MAYA, member('ben'), member('zoe'))
    await everyone.set('scout', SEEN, true)
    expect(offered().map(({ email }) => email)).toHaveLength(2)
    state.teamOnly = ['other']
    state.answer = listOf(MAYA, member('ben'))
    state.told = []
    await everyone.sync()
    expect(offered().map(({ email }) => email)).toEqual(['ben@acme.example'])
    expect(state.told.length).toBeGreaterThan(0)
    await accept('zoe')
    expect(access('zoe')).toBe('none')
  })
})
