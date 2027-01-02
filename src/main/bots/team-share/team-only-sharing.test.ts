// A team that only shares bots with its members, from the calls that share one down to what the sign-in
// service answers. What this catches is a new share outside, and somebody on the team being refused.
import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { OrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import type { OrcaCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import { getMainHttpClient } from '../../network/http-client'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import { makeTestBot } from '../core/bot.test-fixture'
import { createBotHarness } from '../workspaces/bot-home-wiring.test-fixture'
import type { BotInviteCloudCall } from './bot-invite-email'
import { assertMayAccept } from './team-only-sharing'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

const OUTSIDE = 'only shares bots with its members'
const OFFLINE = 'Check your connection and try again'
const cloud = { userId: 'acct-maya', cloudProfileId: 'c', email: 'maya@acme.example', linkedAt: 1 }
const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
const member = (name: string, isIn = true) => ({
  userId: isIn ? `acct-${name}` : null,
  email: `${name}@acme.example`
})
const account = (name: string, more: object = {}): BotShare => ({
  kind: 'account',
  shareId: `share-${name}`,
  accountId: `acct-${name}`,
  email: `${name}@acme.example`,
  addedAt: 1,
  ...more
})

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  installOrcaServerSignIn(null)
  observeActiveTeamProfile('/team-only', createDefaultLocalOrcaProfile(1))
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }))
})

/** `rules`: the teams that have the rule, as the service says now; null while it can't be reached, and
 *  'unusable' for an answer without rules the app can read. */
async function rig(shares: BotShare[] = []) {
  const state: {
    account: typeof cloud
    rules: string[] | 'unusable' | null
    members: Record<string, unknown[] | null>
  } = {
    account: cloud,
    rules: [],
    members: {}
  }
  initializeActiveTeamProfile('/team-only', profile)
  const signIn: Pick<OrcaServerSignIn, 'refreshIfSignedIn' | 'dispose'> = {
    dispose: () => {},
    refreshIfSignedIn: async () => {
      if (!state.rules) {
        return false
      }
      observeActiveTeamSession('/team-only', profile.id, {
        identity: state.account,
        accessToken: 'a',
        refreshToken: 'r',
        expiresAt: 1,
        capabilities:
          state.rules === 'unusable'
            ? { flags: {}, refreshedAt: 1, refreshedAtSource: 'fallback' }
            : {
                flags: { team_settings: true },
                refreshedAt: 1,
                receivedAt: 1,
                refreshedAtSource: 'server',
                teamPolicy: { orgIds: ['acme', 'beta'], botSharingInsideOrgIds: state.rules }
              }
      })
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two members the check uses.
  installOrcaServerSignIn(signIn as OrcaServerSignIn)
  const harness = await createBotHarness(makeTestBot({ id: 'scout', shares }), folders)
  const asked = vi.spyOn(getMainHttpClient(), 'fetch').mockImplementation(async (url) => {
    const members = state.members[/orgs\/(\w+)\/members/.exec(String(url))?.[1] ?? '']
    return Response.json({ members }, { status: members ? 200 : 503 })
  })
  const call: BotInviteCloudCall = async (ask) => ({
    status: 'ok',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: none of the calls here reads the session.
    value: await ask('token', 'https://auth.example', {} as OrcaCloudSession)
  })
  const connector = { signedInAccount: () => 'acct-maya', sharesHeld: async () => [] }
  const runtime = {
    parts: {
      bots: { records: harness.bots, getConnectorCloud: () => connector, botCloudAuth: call }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset the handlers read.
  const context = { runtime } as unknown as RpcContext
  const run = (name: string, params: object) =>
    BOT_TEAM_SHARES_METHODS.find((method) => method.name === `bots.teamShares.${name}`)!.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call below passes its method's own params.
      { botId: 'scout', ...params } as never,
      context
    )
  return {
    state,
    asked,
    add: (...names: string[]) =>
      run('add', { emails: names.map((name) => `${name}@acme.example`) }),
    again: (name: string, emailOnly = false) =>
      run('resend', { shareId: `share-${name}`, emailOnly }),
    accept: (name: string) =>
      assertMayAccept(
        harness.bots.list(),
        { botId: 'scout', shareId: `share-${name}`, accountId: `acct-${name}` },
        call
      ),
    shared: () => (harness.bot().shares ?? []).map(({ email }) => email.split('@')[0])
  }
}

it('refuses whoever is new and outside, and leaves who has the bot', async () => {
  const r = await rig([
    account('zoe', { acceptedAt: 2 }),
    account('tom'),
    account('kim', { declinedAt: 2 }),
    // Through another team alone: by hand would be a new share.
    account('sam', { shareId: 'team-k-sam', acceptedAt: 2 }),
    account('uma', { shareId: 'team-k-uma', declinedAt: 2 })
  ])
  r.state.rules = ['acme']
  r.state.members.acme = [member('maya'), member('ben'), member('nia', false)]
  await expect(r.add('lee')).rejects.toThrow(OUTSIDE)
  await expect(r.add('ben', 'lee')).rejects.toThrow(OUTSIDE)
  await expect(r.add('sam')).rejects.toThrow(OUTSIDE)
  await expect(r.add('uma')).rejects.toThrow(OUTSIDE)
  await expect(r.again('kim')).rejects.toThrow(OUTSIDE)
  await expect(r.again('tom', true)).rejects.toThrow(OUTSIDE)
  await expect(r.accept('tom')).rejects.toThrow(OUTSIDE)
  await r.accept('zoe')
  await r.add('zoe', 'ben', 'nia')
  expect(r.shared()).toEqual(['zoe', 'tom', 'kim', 'sam', 'uma', 'ben', 'nia'])

  // On both teams with the rule, by account when the address is another one.
  r.state.rules = ['acme', 'beta']
  r.state.members.beta = [{ userId: 'acct-tom', email: 'other@beta.example' }]
  await expect(r.accept('tom')).rejects.toThrow(OUTSIDE)
  r.state.members.acme = [member('tom')]
  await r.accept('tom')
})

it('refuses without an answer only where the last known rule blocks', async () => {
  const r = await rig()
  await r.add('ben')
  r.state.rules = null
  await r.add('lee')
  expect(r.asked).not.toHaveBeenCalled()

  r.state.rules = ['acme']
  await expect(r.add('tom')).rejects.toThrow(OFFLINE)
  r.state.members.acme = []
  await expect(r.add('tom')).rejects.toThrow(OFFLINE)
  r.state.members.acme = [member('tom')]
  r.state.rules = null
  await expect(r.add('tom')).rejects.toThrow(OFFLINE)
  r.state.rules = 'unusable'
  await expect(r.add('lou')).rejects.toThrow(OUTSIDE)
  r.state.rules = null
  await expect(r.add('lou')).rejects.toThrow(OFFLINE)
  r.state.rules = ['acme']
  await r.add('tom')
  r.state.rules = []
  await r.add('zoe')
  expect(r.shared()).toEqual(['ben', 'lee', 'tom', 'zoe'])
})

it('keeps the last known rule for its own account only', async () => {
  const r = await rig()
  r.state.rules = ['acme']
  r.state.members.acme = [member('ben')]
  await expect(r.add('lee')).rejects.toThrow(OUTSIDE)
  r.state.account = { ...cloud, userId: 'acct-other', cloudProfileId: 'c2' }
  observeActiveTeamProfile('/team-only', { ...profile, cloud: r.state.account })
  r.state.rules = 'unusable'
  await r.add('lee')
  expect(r.shared()).toEqual(['lee'])
})
