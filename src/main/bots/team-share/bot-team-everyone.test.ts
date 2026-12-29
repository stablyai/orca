import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { makeTestBot } from '../core/bot.test-fixture'
import { BotShareRoles } from './bot-share-roles'
import { BotTeamEveryone, TEAM_UNREAD_PAUSE_MS } from './bot-team-everyone'
import type { TeamListRead } from './team-list-read'
import type { TeamPerson } from './team-share-plan'

const person = (name: string, role: TeamPerson['role'] = 'member'): TeamPerson => ({
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  name,
  role
})
const byHand = (name: string): BotShare => ({
  kind: 'account',
  shareId: `hand-${name}`,
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  addedAt: 1
})
const MAYA = person('maya', 'owner')

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'team-everyone-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function rig(shares: BotShare[] = []) {
  const state = {
    bot: makeTestBot({ id: 'scout', shares }),
    read: { kind: 'team', people: [MAYA] } as TeamListRead,
    account: 'acct-maya' as string | null,
    now: 1_000,
    fullAccessSeen: [] as string[]
  }
  const shareRoles = new BotShareRoles({
    file: () => join(folder, 'roles.json'),
    bots: () => [state.bot],
    changed: () => {}
  })
  const access = (name: string) =>
    shareRoles.accessOf({ botId: 'scout', accountId: `acct-${name}` })
  const setShares = (next: Bot['shares']) => {
    state.bot = { ...state.bot, shares: next }
    for (const share of next ?? []) {
      const fromTeam = share.kind === 'account' && !share.shareId.startsWith('hand-')
      if (fromTeam && !shareRoles.originOf(share.shareId)) {
        state.fullAccessSeen.push(share.accountId)
      }
    }
  }
  const make = () =>
    new BotTeamEveryone({
      file: join(folder, 'everyone.json'),
      records: {
        list: () => [state.bot],
        update: async (_id, edit) => {
          const updates = typeof edit === 'function' ? edit(state.bot) : edit
          if (updates?.shares) {
            setShares(updates.shares)
          }
          return state.bot
        },
        shareRoles
      },
      activeTeam: () => ({ orgId: 'acme', teamName: 'Acme' }),
      account: () => state.account,
      readTeam: async () => state.read,
      endShare: async (_id, shareId) =>
        setShares(state.bot.shares?.filter((share) => share.shareId !== shareId)),
      sharingOn: () => true,
      now: () => state.now
    })
  const people = () =>
    (state.bot.shares ?? []).flatMap((share) => (share.kind === 'account' ? share.accountId : []))
  const team = (...others: TeamPerson[]) => {
    state.read = { kind: 'team', people: [MAYA, ...others] }
  }
  return { state, everyone: make(), make, access, people, team, shareRoles }
}

describe('Everyone on the team', () => {
  it('follows the team: joins, role changes and leaving, never the owner', async () => {
    const r = rig()
    r.team(person('ben', 'admin'), person('lea'))
    await r.everyone.set('scout', true)
    expect(r.people()).toEqual(['acct-ben', 'acct-lea'])
    expect([r.access('ben'), r.access('lea')]).toEqual(['full', 'member'])
    expect(r.state.fullAccessSeen).toEqual([])

    r.team(person('ben'), person('kim'))
    await r.everyone.sync()
    expect(r.people()).toEqual(['acct-ben', 'acct-kim'])
    expect(r.access('ben')).toBe('member')

    await r.everyone.set('scout', false)
    expect(r.people()).toEqual([])
  })

  it('uses the team role for someone added by hand, and gives their own access back after', async () => {
    const invite: BotShare = {
      kind: 'invite',
      shareId: 'hand-kim',
      email: 'kim@acme.example',
      addedAt: 1
    }
    const r = rig([byHand('lea'), byHand('zoe'), invite])
    r.team(person('lea'), person('kim'))
    await r.everyone.set('scout', true)
    expect([r.access('lea'), r.access('kim'), r.access('zoe')]).toEqual([
      'member',
      'member',
      'full'
    ])
    await r.everyone.set('scout', false)
    expect([r.access('lea'), r.access('kim'), r.access('zoe')]).toEqual(['full', 'full', 'full'])
    expect(r.state.bot.shares?.map((share) => share.shareId)).toEqual([
      'hand-lea',
      'hand-zoe',
      'hand-kim'
    ])
  })

  it('keeps people for an hour without the list, then pauses them until it reads again', async () => {
    const r = rig()
    r.team(person('ben', 'admin'))
    await r.everyone.set('scout', true)
    const [share] = r.state.bot.shares!
    r.state.read = { kind: 'unread' }
    r.state.now += TEAM_UNREAD_PAUSE_MS
    await r.everyone.sync()
    expect(r.access('ben')).toBe('full')
    r.state.now += 1
    // A restart keeps the hour.
    const restarted = r.make()
    await restarted.sync()
    expect(r.access('ben')).toBe('none')
    expect(await restarted.view('scout', false)).toMatchObject({ on: true, paused: true })
    r.team(person('ben', 'admin'))
    await restarted.sync()
    expect(r.access('ben')).toBe('full')
    expect(r.state.bot.shares![0]!.shareId).toBe(share!.shareId)
  })

  it('ends when the owner left the team, not when another account is signed in', async () => {
    const r = rig()
    r.team(person('ben'))
    await r.everyone.set('scout', true)
    r.state.read = { kind: 'not-on-it' }
    r.state.account = 'acct-other'
    await r.everyone.sync()
    expect(r.people()).toEqual(['acct-ben'])
    r.state.account = 'acct-maya'
    await r.everyone.sync()
    expect(r.people()).toEqual([])
    expect(await r.everyone.view('scout', false)).toMatchObject({ on: false })
  })

  it('refuses a team past 50, and leaves out who comes after the 50th', async () => {
    const many = Array.from({ length: 50 }, (_, index) => person(`p${index}`))
    const r = rig([byHand('zoe')])
    r.team(...many)
    await expect(r.everyone.set('scout', true)).rejects.toThrow('too many people')
    expect(r.people()).toEqual(['acct-zoe'])
    expect(await r.everyone.view('scout', true)).toMatchObject({ on: false, tooMany: true })

    r.team(...many.slice(1))
    await r.everyone.set('scout', true)
    r.team(...many, person('late', 'admin'))
    await r.everyone.sync()
    expect(r.people()).toHaveLength(50)
    expect(r.people()).toContain('acct-p49')
    expect(await r.everyone.view('scout', false)).toMatchObject({ on: true, leftOut: 2 })
  })
})
