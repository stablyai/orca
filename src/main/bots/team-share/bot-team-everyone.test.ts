// Who has a bot through a team, over a real roles file and what the sign-in service answers. What this
// catches is somebody who left the team, or has a lower role, keeping or getting back the bot.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import {
  BOT_MAX_SHARES,
  withBotShareInvites,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import {
  acceptBotShare,
  answerBotShare,
  resolveBotShareInvite
} from '../sharing/bot-team-share-deliveries'
import nacl from 'tweetnacl'
import { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { bindBotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-offer'
import { shareDeviceGranted } from './bot-share-access'
import { makeTestBot } from '../core/bot.test-fixture'
import { BotShareRoles } from './bot-share-roles'
import { BotTeamEveryone } from './bot-team-everyone'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { endBotShare } from './end-bot-share'
import { renewedTeamShareId, teamShareId, toldTeamOf, withTeamOffers } from './team-offers'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const member = (name: string, role = 'member', email: string | null = `${name}@acme.example`) => ({
  userId: `acct-${name}`,
  email,
  displayName: name,
  role
})
const MAYA = member('maya', 'owner')
const listOf = (...members: unknown[]) => ({ status: 200, body: { teamPlan: true, members } })
const NOT_ON_IT = { status: 403, body: { error: 'not_a_member' } }
const DOWN = { status: 503, body: null }
const byHand = (name: string, more: object = { level: 'admin' }): BotAccountShare => ({
  kind: 'account',
  shareId: `hand-${name}`,
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  addedAt: 1,
  ...more
})
const SEEN = { orgId: 'acme', ownerId: 'acct-maya' }
const endsNothing = async () => true

let folder: string
let clock: number
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'team-everyone-'))
  clock = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

function rig(shares: BotShare[] = [], bots = 1) {
  const state: {
    bots: Bot[]
    answer: { status: number; body: unknown }
    account: string | null
    team: typeof SEEN & { teamName: string }
    asked: number
    told: number
    beforeAnswer: () => Promise<void>
  } = {
    bots: Array.from({ length: bots }, (_, index) =>
      makeTestBot({ id: index === 0 ? 'scout' : `bot-${index}`, shares: index === 0 ? shares : [] })
    ),
    answer: listOf(MAYA),
    account: 'acct-maya',
    team: { ...SEEN, teamName: 'Acme' },
    asked: 0,
    told: 0,
    beforeAnswer: async () => {}
  }
  const file = join(folder, 'roles.json')
  const start = () => {
    const roles = new BotShareRoles({
      file: () => file,
      bots: () => state.bots,
      changed: () => state.told++,
      account: () => state.account
    })
    const records = {
      list: () => state.bots,
      update: async (id: string, edit: unknown) => {
        const saved = state.bots.find((bot) => bot.id === id)!
        const next = { ...saved, ...(typeof edit === 'function' ? edit(saved) : edit) }
        state.bots = state.bots.map((bot) => (bot === saved ? next : bot))
        return next
      },
      shareRoles: roles
    }
    const everyone = new BotTeamEveryone({
      records,
      activeTeam: () => (state.account ? state.team : null),
      ask: async () => {
        state.asked++
        await state.beforeAnswer()
        return state.answer
      },
      account: () => state.account,
      endShare: (id, shareId) =>
        records.update(id, (saved: Bot) => ({
          shares: saved.shares?.filter((share) => share.shareId !== shareId)
        })),
      sharingOn: () => true,
      rules: { teamOnly: () => [], refresh: async () => true, membersFile: () => join(folder, 'm') }
    })
    const access = (name: string) => roles.accessOf({ botId: 'scout', accountId: `acct-${name}` })
    const offered = () =>
      (withTeamOffers(state.bots, (id) => roles.offeringTeam(id))[0]!.shares ?? []).filter(
        (share) => !state.bots[0]!.shares?.includes(share)
      )
    const answer = async (name: string, how: 'accepted' | 'declined') => {
      const share = {
        botId: 'scout',
        accountId: `acct-${name}`,
        shareId: teamShareId(roles.teamOf('scout')!, `acct-${name}`)
      }
      await everyone.answered(share)
      return await answerBotShare(records, { ...share, answer: how }, clock)
    }
    return { roles, records, everyone, access, offered, answer }
  }
  const people = () => (state.bots[0]!.shares ?? []).map((share) => share.email.split('@')[0])
  /** Past what windows share, so the next check asks again. */
  const later = (ms = 5 * MINUTE) => {
    clock += ms
  }
  return { state, file, start, people, later }
}

describe('Everyone on the team', () => {
  it('offers the bot to the team, and gives it to who accepts, a team admin too, as a Member', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'), member('ben', 'admin'), {
      ...member('new'),
      userId: null
    })
    await host.everyone.set('scout', SEEN, true)
    expect(host.offered().map((share) => share.email)).toEqual([
      'ben@acme.example',
      'lea@acme.example'
    ])
    expect([r.people(), host.access('ben')]).toEqual([[], 'none'])
    await host.answer('ben', 'accepted')
    await host.answer('lea', 'accepted')
    expect([host.access('ben'), host.access('lea')]).toEqual(['member', 'member'])

    r.later()
    r.state.answer = listOf(MAYA, member('ben'))
    await host.everyone.sync()
    expect([host.access('ben'), host.access('lea'), r.people()]).toEqual([
      'member',
      'none',
      ['ben']
    ])
  })

  it('1: gives a removed person nothing after a crash that brings their share back', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'), member('lea'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    await host.answer('lea', 'accepted')
    const savedBefore = r.state.bots
    r.later()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.sync()
    // The roles file was written, the bots were not.
    r.state.bots = savedBefore
    let again = r.start()
    expect([again.access('ben'), again.access('lea')]).toEqual(['none', 'member'])
    await again.everyone.sync()
    expect(r.people()).toEqual(['lea'])

    await again.everyone.set('scout', SEEN, false)
    r.state.bots = savedBefore
    again = r.start()
    expect([again.access('ben'), again.access('lea')]).toEqual(['none', 'none'])
    // On once more, for the same people: what was left behind is still no share.
    await again.everyone.set('scout', SEEN, true)
    expect(again.access('lea')).toBe('none')
    await again.everyone.sync()
    expect(r.people()).toEqual([])
  })

  it.each([
    ['empty', listOf()],
    ['without the owner', listOf(member('ben'))],
    ['cut in the middle', listOf(MAYA, { role: 'member' })],
    ['no list', { status: 200, body: null }],
    ['a refusal of another kind', { status: 403, body: { error: 'suspended' } }],
    ['of a team without a plan', { status: 200, body: { teamPlan: false, members: [MAYA] } }],
    ['silent about the plan', { status: 200, body: { members: [MAYA] } }]
  ])('2: changes nobody for a list that is %s', async (_name, broken) => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'), member('zoe'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    const readAt = host.roles.teamOf('scout')!.readAt
    r.later()
    r.state.answer = broken
    await host.everyone.sync()
    expect([host.access('ben'), host.access('zoe'), r.people()]).toEqual([
      'member',
      'full',
      ['zoe', 'ben']
    ])
    expect(host.roles.teamOf('scout')!.readAt).toBe(readAt)
    r.later(90 * 24 * HOUR)
    await host.everyone.sync()
    expect([host.access('ben'), host.access('zoe')]).toEqual(['paused', 'full'])
    expect(r.people()).toEqual(['zoe', 'ben'])
    await host.everyone.set('scout', SEEN, false)
    expect(await host.everyone.view('scout', true)).toBeNull()
  })

  it('2: keeps the role of somebody whose email goes missing', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('lea', 'accepted')
    r.later()
    r.state.answer = listOf(MAYA, member('lea', 'member', null))
    await host.everyone.sync()
    expect(host.access('lea')).toBe('member')
  })

  it('3 and 11: asks once per check for a team, however many bots, windows and checks overlap', async () => {
    const r = rig([], 50)
    const host = r.start()
    await Promise.all(r.state.bots.map((bot) => host.everyone.set(bot.id, SEEN, true)))
    r.later()
    r.state.asked = 0
    await Promise.all([
      host.everyone.sync(),
      host.everyone.sync(),
      host.everyone.view('scout', true),
      host.everyone.view('bot-1', true)
    ])
    expect(r.state.asked).toBe(1)
  })

  it('4: pauses at the hour by itself, before any read, also after a restart', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'), member('zoe'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    r.later(HOUR - 1)
    expect(host.access('ben')).toBe('member')
    r.later(2)
    const again = r.start()
    expect([host.access('ben'), again.access('ben'), again.access('zoe')]).toEqual([
      'paused',
      'paused',
      'full'
    ])
    const closed = vi.fn()
    host.roles.onAccessChanged(closed)
    host.roles.endPaused()
    expect(closed).toHaveBeenCalledWith([{ botId: 'scout', accountId: 'acct-ben' }])
    r.state.answer = DOWN
    await again.everyone.sync()
    expect(await again.everyone.view('scout', false)).toMatchObject({ on: true, paused: true })
    r.later()
    r.state.answer = listOf(MAYA, member('ben', 'admin'), member('zoe'))
    await again.everyone.sync()
    expect(again.access('ben')).toBe('member')
  })

  it('pauses when the owner is not seen on the team, and ends it only when that stands an hour', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    const good = listOf(MAYA, member('ben'), member('zoe'))
    r.state.answer = good
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    r.later()
    r.state.answer = NOT_ON_IT
    await host.everyone.sync()
    expect([host.access('ben'), r.people()]).toEqual(['paused', ['zoe', 'ben']])
    r.later()
    r.state.answer = good
    await host.everyone.sync()
    expect(host.access('ben')).toBe('member')

    r.state.answer = NOT_ON_IT
    r.later()
    await host.everyone.sync()
    r.later(HOUR - 5 * MINUTE)
    await host.everyone.sync()
    expect(host.roles.teamOf('scout')).toBeDefined()
    r.later()
    await host.everyone.sync()
    expect([host.roles.teamOf('scout'), r.people(), host.access('zoe')]).toEqual([
      undefined,
      ['zoe'],
      'full'
    ])
  })

  it('5: a switch that failed has not happened, now or after a restart, and a second Off finishes', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben'))
    const breakDisk = () => {
      rmSync(folder, { recursive: true })
      writeFileSync(folder, 'no folder here')
    }
    expect(host.roles.teamOf('scout')).toBeUndefined()
    breakDisk()
    await expect(host.everyone.set('scout', SEEN, true)).rejects.toThrow()
    expect([host.roles.teamOf('scout'), host.offered()]).toEqual([undefined, []])
    rmSync(folder)
    mkdirSync(folder)
    expect(r.start().roles.teamOf('scout')).toBeUndefined()

    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    breakDisk()
    await expect(host.everyone.set('scout', SEEN, false)).rejects.toThrow()
    expect([host.roles.teamOf('scout')?.orgId, host.access('ben')]).toEqual(['acme', 'member'])
    rmSync(folder)
    mkdirSync(folder)
    const leftover = r.state.bots
    await host.everyone.set('scout', SEEN, false)
    r.state.bots = leftover
    await host.everyone.set('scout', SEEN, false)
    expect(r.people()).toEqual([])
  })

  it('5: leaves a file it cannot read as it is, and drops nobody', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    writeFileSync(r.file, '{"v":2,"newer":true}')
    const again = r.start()
    await again.everyone.sync()
    await expect(again.everyone.set('scout', SEEN, false)).rejects.toThrow(/^Orca can’t read/)
    expect(await again.everyone.view('scout', false)).toMatchObject({ readable: false, roles: {} })
    expect([again.access('ben'), again.access('zoe'), r.people()]).toEqual([
      'paused',
      'full',
      ['zoe', 'ben']
    ])
    expect(readFileSync(r.file, 'utf8')).toBe('{"v":2,"newer":true}')
  })

  it('6: keeps what happened by hand while the team was read', async () => {
    const invite: BotShare = {
      kind: 'invite',
      shareId: 'hand-kim',
      email: 'kim@acme.example',
      addedAt: 1
    }
    const r = rig([byHand('zoe'), invite])
    const host = r.start()
    const good = listOf(MAYA, member('kim'), member('zoe'))
    r.state.answer = good
    await host.everyone.set('scout', SEEN, true)
    // One line for a person: the invite they have by hand.
    expect(host.offered()).toEqual([])
    r.later()
    r.state.beforeAnswer = async () => {
      const kim = { botId: 'scout', shareId: 'hand-kim', accountId: 'acct-kim' }
      await resolveBotShareInvite(
        host.records,
        {
          ...kim,
          kind: 'share_resolved',
          deliveryId: 'resolved-kim',
          expiresAt: clock + HOUR,
          conversation: { source: 'orca', externalId: kim.shareId },
          email: invite.email
        },
        endsNothing
      )
      expect(host.access('kim')).toBe('member')
      await answerBotShare(host.records, { ...kim, answer: 'declined' }, clock)
      await host.records.update('scout', (bot: Bot) => ({
        shares: bot.shares?.filter((share) => share.shareId !== 'hand-zoe')
      }))
    }
    await host.everyone.sync()
    expect(r.state.bots[0]!.shares).toMatchObject([{ shareId: 'hand-kim', declinedAt: clock }])
    expect(host.access('zoe')).toBe('none')
    await host.everyone.set('scout', SEEN, false)
    expect(r.people()).toEqual(['kim'])
  })

  it('never lowers access by hand: on, off, on again, demoted, off the team, after a restart', async () => {
    const r = rig([{ ...byHand('lea'), acceptedAt: 5 }, byHand('ben')])
    const host = r.start()
    const before = r.state.bots[0]!.shares
    const both = () =>
      [host, r.start()].flatMap(({ access }) => [access('lea'), access('ben')]).join()
    const roles = async () => (await host.everyone.view('scout', false))?.roles
    for (const on of [true, false, true]) {
      r.state.answer = listOf(MAYA, member('lea'), member('ben', 'admin'))
      await host.everyone.set('scout', SEEN, on)
      expect(both()).toBe('full,full,full,full')
    }
    expect(await roles()).toEqual({ 'hand-lea': 'member', 'hand-ben': 'admin' })
    r.later()
    r.state.answer = listOf(MAYA, member('ben'))
    await host.everyone.sync()
    expect([both(), await roles()]).toEqual(['full,full,full,full', { 'hand-ben': 'member' }])
    expect(r.state.bots[0]!.shares).toEqual(before)
  })

  /** Adds the address by hand; the sign-in service says whose it is now. */
  const addByHand = async (
    host: ReturnType<ReturnType<typeof rig>['start']>,
    name: string,
    accountId = `acct-${name}`,
    ends = true
  ) => {
    const shareId = `hand-${++clock}`
    await host.records.update('scout', (bot: Bot) => ({
      shares: withBotShareInvites(bot.shares ?? [], [`${name}@acme.example`], () => ({
        shareId,
        addedAt: clock
      }))
    }))
    return { shareId, ended: await resolve(host, name, shareId, accountId, ends) }
  }
  const resolve = async (
    host: ReturnType<ReturnType<typeof rig>['start']>,
    name: string,
    shareId: string,
    accountId = `acct-${name}`,
    ends = true
  ) => {
    // Whose devices are ended.
    const ended: string[] = []
    await resolveBotShareInvite(
      host.records,
      {
        kind: 'share_resolved',
        botId: 'scout',
        shareId,
        accountId,
        deliveryId: shareId,
        expiresAt: clock + HOUR,
        conversation: { source: 'orca', externalId: shareId },
        email: `${name}@acme.example`,
        name: 'Their Name'
      },
      async (_botId, whose) => {
        ended.push(whose)
        return ends
      }
    )
    return ended
  }
  const removeByHand = async (
    host: ReturnType<ReturnType<typeof rig>['start']>,
    shareId: string
  ) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the parts a removal uses.
    const runtime = {
      parts: {
        bots: { records: host.records },
        host: { botShareDevices: null },
        commands: { automations: { listForScope: () => ({ automations: [] }) } },
        workspaceRemoval: { teammateWorkspaceEnding: { endUnshared: async () => {} } }
      }
    } as unknown as OrcaRuntimeService
    await endBotShare(runtime, 'scout', shareId)
  }

  it('gives the bot by hand to whoever has the address now, not to who had it', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('lea', 'accepted')
    const { ended } = await addByHand(host, 'lea', 'acct-new')
    expect([ended, host.access('lea'), host.access('new')]).toEqual([[], 'member', 'member'])
  })

  it('ends what a Member had before they are asked about full access, as a new share', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('lea', 'accepted')
    await host.records.update('scout', (bot: Bot) => ({
      shares: bot.shares!.map((share) => ({ ...share, homeSessionId: 'leas-home' }))
    }))
    const { shareId, ended } = await addByHand(host, 'lea')
    expect(ended).toEqual(['acct-lea'])
    // Asked, not in yet, and their Home chat is still theirs.
    const [share, ...others] = r.state.bots[0]!.shares!
    expect([share, others]).toMatchObject([{ shareId, homeSessionId: 'leas-home' }, []])
    expect(share).not.toHaveProperty('acceptedAt')
  })

  it('lets a device in for the share it accepted alone, whether ending it worked or not', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('lea', 'accepted')
    const throughTeam = r.state.bots[0]!.shares![0]!.shareId
    const open = () => new BotShareDeviceStore(folder, (d) => shareDeviceGranted(r.state.bots, d))
    const store = open()
    const lea = { botId: 'scout', accountId: 'acct-lea' }
    const key = () => Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
    const [computerKey, phoneKey] = [key(), key()]
    const accept = async (acceptedShareId?: string) =>
      (await bindBotShareDevice(store, { ...lea, devicePublicKey: computerKey, acceptedShareId }))
        .device.deviceId
    const computer = await accept()
    const phone = await bindBotShareDevice(store, {
      ...lea,
      devicePublicKey: phoneKey,
      phone: { parentDeviceId: computer, shareId: throughTeam }
    })
    const signIn = (devices = store) =>
      [computer, phone.device.deviceId].map((id) => devices.lookupDeviceKey(id).kind)
    // One from before devices kept their share never counts for the team's.
    expect(signIn()).toEqual(['refused', 'refused'])
    await accept(throughTeam)
    expect(signIn()).toEqual(['found', 'found'])

    // A name alone ends nothing.
    expect(await resolve(host, 'lea', throughTeam)).toEqual([])
    const { shareId, ended } = await addByHand(host, 'lea', 'acct-lea', false)
    expect([ended, signIn()]).toEqual([['acct-lea'], ['refused', 'refused']])
    // An accept of the ended share that was already on its way.
    await accept(throughTeam)
    expect(signIn()).toEqual(['refused', 'refused'])
    expect(await accept(shareId)).toBe(computer)
    // The ended share's accept once more, late.
    await accept(throughTeam)
    expect([signIn(), signIn(open())]).toEqual([
      ['found', 'found'],
      ['found', 'found']
    ])
  })

  it('takes nothing away when the offer that follows a removal can’t be saved', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('zoe'))
    await host.everyone.set('scout', SEEN, true)
    vi.spyOn(host.roles, 'saveTeams').mockRejectedValueOnce(new Error('disk full'))
    const { shareId } = r.state.bots[0]!.shares![0]!
    await expect(removeByHand(host, shareId)).rejects.toThrow('disk full')
    expect([r.people(), host.access('zoe')]).toEqual([['zoe'], 'full'])
  })

  it('asks afresh through the team after a removal by hand, and after a return to the team', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'), member('kim'))
    await host.everyone.set('scout', SEEN, true)
    const offers = () => host.offered().map((share) => share.shareId)
    const first = offers()
    await host.answer('lea', 'accepted')
    await host.answer('kim', 'declined')
    for (const name of ['lea', 'kim']) {
      await removeByHand(host, (await addByHand(host, name)).shareId)
    }
    const second = offers()
    // The same until answered, also after a restart.
    expect(r.start().offered()).toEqual(host.offered())
    r.later()
    r.state.answer = listOf(MAYA)
    await host.everyone.sync()
    r.later()
    r.state.answer = listOf(MAYA, member('lea'), member('kim'))
    await host.everyone.sync()
    expect(new Set([...first, ...second, ...offers()]).size).toBe(6)
    await host.answer('lea', 'accepted')
    expect(host.access('lea')).toBe('member')
  })

  it('7: keeps a decline, and asks again only under an id that is still the team’s', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'declined')
    r.later()
    await host.everyone.sync()
    expect([host.offered(), r.people(), host.access('ben')]).toEqual([[], ['ben'], 'none'])
    const renewed = renewedTeamShareId(host.roles.teamOf('scout'), 'acct-ben')
    await host.records.update('scout', () => ({
      shares: [{ ...byHand('ben', {}), shareId: renewed }]
    }))
    expect(host.access('ben')).toBe('member')
    await host.everyone.set('scout', SEEN, false)
    expect(r.people()).toEqual([])
  })

  it('7 and 8: never passes 50, keeps places, and counts who is left out from the list of now', async () => {
    const many = Array.from({ length: BOT_MAX_SHARES }, (_, index) => member(`p${index}`))
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, ...many)
    await expect(host.everyone.set('scout', SEEN, true)).rejects.toThrow('too many people')
    expect(await host.everyone.view('scout', false)).toMatchObject({ on: false, leftOut: 1 })

    r.later()
    r.state.answer = listOf(MAYA, ...many.slice(1))
    await host.everyone.set('scout', SEEN, true)
    const [last] = host.offered().slice(-1)
    await host.records.update('scout', (bot: Bot) => ({ shares: [...bot.shares!, byHand('kim')] }))
    expect(host.offered()).toHaveLength(BOT_MAX_SHARES - 2)
    expect(await host.everyone.view('scout', false)).toMatchObject({ on: true, leftOut: 1 })
    await host.everyone.answered({ botId: 'scout', shareId: last!.shareId, accountId: 'acct-p9' })
    expect(r.people()).toEqual(['zoe', 'kim'])

    const first = host.offered()[0]!.email
    r.later()
    r.state.answer = listOf(MAYA, member('late', 'admin'), ...many.slice(1).toReversed())
    await host.everyone.sync()
    expect(host.offered()[0]!.email).toBe(first)
    expect(host.offered().map((share) => share.email)).not.toContain('late@acme.example')
    expect(await host.everyone.view('scout', false)).toMatchObject({ leftOut: 2 })
  })

  it('9: turns on only for the team and owner that were shown', async () => {
    const r = rig()
    const host = r.start()
    r.state.beforeAnswer = async () => {
      r.state.team = { ...SEEN, orgId: 'other', teamName: 'Other' }
    }
    await expect(host.everyone.set('scout', SEEN, true)).rejects.toThrow('Your team changed')
    expect(host.roles.teamOf('scout')).toBeUndefined()

    r.later()
    r.state.team = { ...SEEN, teamName: 'Acme' }
    r.state.beforeAnswer = async () => {}
    await host.everyone.set('scout', SEEN, true)
    r.state.team = { ...SEEN, orgId: 'other', teamName: 'Other' }
    expect(await host.everyone.view('scout', false)).toMatchObject({ on: true, teamName: 'Acme' })
  })

  it('takes nothing about the team from another account’s answer', async () => {
    const r = rig()
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    r.later()
    r.state.answer = NOT_ON_IT
    r.state.beforeAnswer = async () => {
      r.state.account = 'acct-other'
    }
    await host.everyone.sync()
    r.state.account = 'acct-maya'
    expect(host.access('ben')).toBe('member')
  })

  it('gives and offers nothing through the team while another account is signed in, or it is paused', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'), member('lea'), member('zoe', 'admin'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    const lea = host.offered()[0]!
    // Asked again after declining: saved, and not accepted.
    const again = { ...byHand('mia', {}), shareId: `${lea.shareId}-again` }
    const told = () =>
      withTeamOffers(
        [{ ...r.state.bots[0]!, shares: [...r.state.bots[0]!.shares!, again] }],
        (id) => host.roles.offeringTeam(id)
      )[0]!.shares!.map((share) => share.email.split('@')[0])
    const toldTeam = () => toldTeamOf(host.roles, 'scout')
    expect([told(), toldTeam()]).toEqual([['zoe', 'ben', 'mia', 'lea'], SEEN.orgId])
    const nobodyNew = async () => {
      expect([told(), toldTeam()]).toEqual([['zoe', 'ben'], undefined])
      expect(() => renewedTeamShareId(host.roles.offeringTeam('scout'), 'acct-lea')).toThrow()
      expect([host.access('ben'), host.access('zoe'), host.offered()]).toEqual([
        'paused',
        'full',
        []
      ])
      await host.everyone.answered({ botId: 'scout', accountId: 'acct-lea', shareId: lea.shareId })
      expect(r.people()).toEqual(['zoe', 'ben'])
    }
    r.state.account = 'acct-sam'
    await nobodyNew()
    r.state.told = 0
    host.roles.endPaused()
    host.roles.endPaused()
    expect(r.state.told).toBe(1)
    r.state.account = 'acct-maya'
    expect([host.access('ben'), host.offered()]).toEqual(['member', [lea]])
    r.later(HOUR + 1)
    await nobodyNew()
  })

  it('makes no pairing offer for a saved share of the team while it is paused or once they left', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('lea'))
    await host.everyone.set('scout', SEEN, true)
    // Asked again after declining: saved, and not accepted.
    const lea = { ...byHand('lea', {}), shareId: `${host.offered()[0]!.shareId}-again` }
    r.state.bots = [{ ...r.state.bots[0]!, shares: [byHand('zoe'), lea] }]
    const paired = async (share: BotAccountShare) => {
      const mintOffer = vi.fn(() => Promise.reject(new Error('made')))
      await acceptBotShare(
        {
          bots: host.records,
          accessOf: (person) => host.roles.accessOf(person),
          mintOffer,
          revokeDevices: async () => true,
          putOffer: async () => ({ ok: true })
        },
        {
          kind: 'share_accept',
          deliveryId: 'late',
          expiresAt: clock + HOUR,
          conversation: { source: 'orca', externalId: share.shareId },
          shareId: share.shareId,
          botId: 'scout',
          accountId: share.accountId,
          devicePublicKey: 'device',
          sealKey: 'seal'
        }
      ).catch(() => {})
      return mintOffer.mock.calls.length > 0
    }
    const both = async () => [await paired(lea), await paired(byHand('zoe'))]
    expect(await both()).toEqual([true, true])
    r.state.account = 'acct-sam'
    expect(await both()).toEqual([false, true])
    r.state.account = 'acct-maya'
    r.later(HOUR + 1)
    expect(await both()).toEqual([false, true])
    r.state.answer = listOf(MAYA)
    await host.everyone.view('scout', true)
    expect(await both()).toEqual([false, true])
  })

  it('one read is for every bot of the team, and a failed one is not kept', async () => {
    const r = rig([], 2)
    const host = r.start()
    r.state.answer = listOf(MAYA, member('ben', 'admin'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('ben', 'accepted')
    r.state.asked = 0
    await r.start().everyone.sync()
    await host.everyone.view('bot-1', true)
    expect(r.state.asked).toBe(0)
    r.later(MINUTE)
    r.state.answer = listOf(MAYA, member('ben'))
    await host.everyone.view('bot-1', true)
    expect([r.state.asked, host.access('ben')]).toEqual([1, 'member'])

    r.later(MINUTE)
    r.state.answer = DOWN
    await host.everyone.view('bot-1', true)
    r.state.answer = listOf(MAYA)
    await host.everyone.set('bot-1', SEEN, true)
    expect(host.access('ben')).toBe('none')
  })

  it('does not bring a bot deleted during a read back', async () => {
    const r = rig()
    const host = r.start()
    await host.everyone.set('scout', SEEN, true)
    r.later()
    r.state.beforeAnswer = async () => {
      r.state.bots = []
      await host.roles.saveTeams(new Map([['scout', null]]))
    }
    await host.everyone.sync()
    expect(r.start().roles.teamOf('scout')).toBeUndefined()
  })

  it('stays off when a read lands while Off is still being saved', async () => {
    const r = rig()
    const host = r.start()
    await host.everyone.set('scout', SEEN, true)
    r.later()
    let off: Promise<void> | undefined
    r.state.beforeAnswer = async () => {
      off = host.everyone.set('scout', SEEN, false)
    }
    await host.everyone.sync()
    await off
    expect(host.roles.teamOf('scout')).toBeUndefined()
    expect(r.start().roles.teamOf('scout')).toBeUndefined()
  })

  it('keeps somebody added by hand under another address when the switch goes off', async () => {
    const invite: BotShare = {
      kind: 'invite',
      shareId: 'hand-kim',
      email: 'kim@home.example',
      addedAt: 1
    }
    const r = rig([invite])
    const host = r.start()
    r.state.answer = listOf(MAYA, member('kim'))
    await host.everyone.set('scout', SEEN, true)
    await host.answer('kim', 'accepted')
    await resolveBotShareInvite(
      host.records,
      {
        kind: 'share_resolved',
        botId: 'scout',
        shareId: 'hand-kim',
        accountId: 'acct-kim',
        deliveryId: 'resolved-kim',
        expiresAt: clock + HOUR,
        conversation: { source: 'orca', externalId: 'hand-kim' },
        email: invite.email
      },
      endsNothing
    )
    expect([r.people(), host.access('kim')]).toEqual([['kim'], 'member'])
    await host.everyone.set('scout', SEEN, false)
    expect(host.access('kim')).toBe('member')
  })

  it('counts an account that is listed twice once, with the lesser role', async () => {
    const r = rig([byHand('zoe')])
    const host = r.start()
    r.state.answer = listOf(
      MAYA,
      member('ben'),
      member('ben', 'admin'),
      member('zoe', 'admin'),
      member('zoe')
    )
    await host.everyone.set('scout', SEEN, true)
    expect(host.offered().length).toBe(1)
    expect((await host.everyone.view('scout', false))?.roles).toEqual({ 'hand-zoe': 'member' })
    const other = { ...SEEN, orgId: 'other' }
    await expect(host.everyone.set('scout', other, false)).rejects.toThrow('Your team changed')
  })
})
