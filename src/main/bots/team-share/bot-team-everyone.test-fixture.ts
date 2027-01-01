// A bot with its real roles file, what the sign-in service answers, and what the owner does by hand.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import {
  withBotShareInvites,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { answerBotShare, resolveBotShareInvite } from '../sharing/bot-team-share-deliveries'
import { BotShareRoles } from './bot-share-roles'
import { BotTeamEveryone } from './bot-team-everyone'
import { endBotShare } from './end-bot-share'
import { teamShareId, withTeamOffers } from './team-offers'

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const member = (
  name: string,
  role = 'member',
  email: string | null = `${name}@acme.example`
) => ({
  userId: `acct-${name}`,
  email,
  displayName: name,
  role
})
export const MAYA = member('maya', 'owner')
export const listOf = (...members: unknown[]) => ({
  status: 200,
  body: { teamPlan: true, members }
})
export const NOT_ON_IT = { status: 403, body: { error: 'not_a_member' } }
export const DOWN = { status: 503, body: null }
export const byHand = (name: string): BotAccountShare => ({
  kind: 'account',
  shareId: `hand-${name}`,
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  addedAt: 1
})
export const SEEN = { orgId: 'acme', ownerId: 'acct-maya' }
export const endsNothing = async () => true

export let folder: string
export let clock: number

/** A new folder and a clock that stands still, for each test in the calling file. */
export function withTeamFolder(): void {
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'team-everyone-'))
    clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(folder, { recursive: true, force: true })
  })
}

export function rig(shares: BotShare[] = [], bots = 1) {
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
        const updates = typeof edit === 'function' ? edit(saved) : edit
        const next = { ...saved, ...updates }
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
      sharingOn: () => true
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

/** Adds the address by hand; the sign-in service says whose it is now. */
export const addByHand = async (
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

export const resolve = async (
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

export const removeByHand = async (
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
