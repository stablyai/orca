import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { withBotShareAnswer, type BotShare } from '#shared/bots/sharing/bot-team-shares'
import {
  openBotTeamShareOffer,
  type BotTeamShareOffer
} from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  acceptBotShare,
  answerBotShare,
  resolveBotShareInvite,
  type BotShareAcceptDeps
} from './bot-team-share-deliveries'
import { botSharedWithAccount } from '../team-share/bot-share-access'
import { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { connectorBots } from '../../connector-cloud/connector-places'
import { makeTestBot } from '../core/bot.test-fixture'
import { withTeamSharingOn } from '../team-share/team-sharing-switch.test-fixture'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import type { RpcContext } from '../../runtime/rpc/core'
import { createBotHarness } from '../workspaces/bot-home-wiring.test-fixture'
import { setMainHttpClient } from '../../network/http-client'

withTeamSharingOn()

const primitives = NODE_PAIRED_E2EE_PRIMITIVES
const device = primitives.generateKeyPair()
const sealKeys = primitives.generateKeyPair()
const key = (bytes: Uint8Array) => primitives.publicKeyToBase64(bytes)

const shares: BotShare[] = [
  {
    kind: 'account',
    shareId: 'share-alice',
    accountId: 'acct-alice',
    name: 'Alice',
    email: 'alice@example.com',
    addedAt: 1
  },
  { kind: 'invite', shareId: 'share-bob', email: 'bob@example.com', addedAt: 1 }
]

const offer: BotTeamShareOffer = {
  v: 1,
  relay: {
    v: 1,
    directorUrl: 'https://director.example.com',
    cellUrl: 'https://cell.example.com',
    assignmentEpoch: 1,
    relayHostId: 'AAAAAAAAAAAAAAAA',
    inviteToken: 'A'.repeat(43),
    e2eeFraming: 2,
    inviteExpiresAt: 2
  },
  hostPublicKeyB64: key(primitives.generateKeyPair().publicKey),
  deviceId: 'share-device-1',
  botId: 'bot-1'
}

function accept(shareId: string, accountId: string) {
  return {
    kind: 'share_accept' as const,
    deliveryId: 'd1',
    expiresAt: 10,
    conversation: { source: 'orca' as const, externalId: shareId },
    shareId,
    botId: 'bot-1',
    accountId,
    devicePublicKey: key(device.publicKey),
    sealKey: key(sealKeys.publicKey)
  }
}

function deps(sent: { ok: true } | { ok: false; error: string }) {
  const putOffer = vi.fn<BotShareAcceptDeps['putOffer']>(async () => sent)
  const mintOffer = vi.fn<BotShareAcceptDeps['mintOffer']>(async () => offer)
  const value: BotShareAcceptDeps = {
    bots: { list: () => [{ id: 'bot-1', shares }] },
    accessOf: () => 'full',
    mintOffer,
    revokeDevices: vi.fn(async () => true),
    putOffer
  }
  return { value, putOffer, mintOffer }
}

describe('share accept on the host', () => {
  it('answers only the account the share names, with the offer sealed to its seal key', async () => {
    const { value, putOffer, mintOffer } = deps({ ok: true })
    await expect(acceptBotShare(value, accept('share-alice', 'acct-eve'))).resolves.toBe(false)
    await expect(acceptBotShare(value, accept('share-bob', 'acct-bob'))).resolves.toBe(false)
    expect(mintOffer).not.toHaveBeenCalled()

    await expect(acceptBotShare(value, accept('share-alice', 'acct-alice'))).resolves.toBe(true)
    expect(mintOffer).toHaveBeenCalledWith({
      botId: 'bot-1',
      accountId: 'acct-alice',
      acceptedShareId: 'share-alice',
      devicePublicKey: key(device.publicKey)
    })
    const [botId, shareId, body] = putOffer.mock.calls[0]!
    expect([botId, shareId, body.devicePublicKey]).toEqual([
      'bot-1',
      'share-alice',
      key(device.publicKey)
    ])
    const open = (secretKey: Uint8Array) =>
      openBotTeamShareOffer(primitives, {
        sealSecretKey: secretKey,
        sealed: body.sealedOffer,
        expect: { botId: 'bot-1' }
      })
    expect(open(sealKeys.secretKey)).toEqual(offer)
    expect(open(device.secretKey)).toBeNull()
  })

  it('ends the device it minted when the share was removed meanwhile, even if that revoke fails', async () => {
    let listed = shares
    const bots = { list: () => [{ id: 'bot-1', shares: listed }] }
    const store = new BotShareDeviceStore(
      mkdtempSync(join(tmpdir(), 'orca-share-race-')),
      (grant) => botSharedWithAccount(bots.list(), grant)
    )
    let deviceId = ''
    const { value, putOffer } = deps({ ok: true })
    const revokeDevices = vi.fn<BotShareAcceptDeps['revokeDevices']>(async () => false)
    const accepted = acceptBotShare(
      {
        ...value,
        bots,
        revokeDevices,
        mintOffer: async (ask) => {
          // The owner removes Alice after the accept was checked, before its row is written.
          listed = []
          deviceId = (
            await store.add({ ...ask, scope: 'runtime', devicePublicKeyB64: ask.devicePublicKey })
          ).deviceId
          return offer
        }
      },
      accept('share-alice', 'acct-alice')
    )
    await expect(accepted).resolves.toBe(false)
    expect(revokeDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')
    expect(putOffer).not.toHaveBeenCalled()
    // The revoke failed and the row is left, yet it signs in as nothing.
    expect(store.get(deviceId)).not.toBeNull()
    expect(store.lookupDeviceKey(deviceId)).toEqual({ kind: 'refused' })
  })
})

describe('a view-only share on the host', () => {
  const viewing = shares.slice(0, 1)

  it('is accepted by their computer alone, answered on its own list, and never becomes a full one', async () => {
    const { value, mintOffer } = deps({ ok: true })
    const saved: { id: string; shares: BotShare[]; viewOnlyShares: BotShare[] } = {
      id: 'bot-1',
      shares: [],
      viewOnlyShares: viewing
    }
    const bots = {
      list: () => [saved],
      update: async (_botId: string, edit: (bot: typeof saved) => object) =>
        Object.assign(saved, edit(saved))
    }
    const asked = accept('share-alice', 'acct-alice')
    const phone = { ...asked, phone: true as const, phonePass: 'pass' }
    const viewer = { ...value, bots, accessOf: () => 'view' as const }
    await expect(acceptBotShare(viewer, phone)).resolves.toBe(false)
    expect(mintOffer).not.toHaveBeenCalled()

    const markAccepted = (answer: Parameters<typeof answerBotShare>[1]) =>
      answerBotShare(bots, answer, 5)
    await expect(acceptBotShare({ ...viewer, markAccepted }, asked)).resolves.toBe(true)
    expect(saved).toEqual({
      id: 'bot-1',
      shares: [],
      viewOnlyShares: [{ ...viewing[0], acceptedAt: 5 }]
    })
  })

  it('ends the device it minted when the person was removed meanwhile', async () => {
    let viewOnlyShares = viewing
    const { value, putOffer } = deps({ ok: true })
    const revokeDevices = vi.fn<BotShareAcceptDeps['revokeDevices']>(async () => true)
    const accepted = acceptBotShare(
      {
        ...value,
        bots: { list: () => [{ id: 'bot-1', shares: [], viewOnlyShares }] },
        accessOf: () => (viewOnlyShares.length > 0 ? 'view' : 'none'),
        revokeDevices,
        mintOffer: async () => {
          viewOnlyShares = []
          return offer
        }
      },
      accept('share-alice', 'acct-alice')
    )
    await expect(accepted).resolves.toBe(false)
    expect(revokeDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')
    expect(putOffer).not.toHaveBeenCalled()
  })
})

describe('a share its teammate declined', () => {
  const declined: BotShare[] = [
    {
      kind: 'account',
      shareId: 'share-alice',
      accountId: 'acct-alice',
      name: 'Alice',
      email: 'alice@example.com',
      addedAt: 1,
      declinedAt: 5
    },
    shares[1]!
  ]

  it('grants nothing: no offer, no device signs in, no later answer, and the hello omits it', async () => {
    const { value, mintOffer, putOffer } = deps({ ok: true })
    const bots = { list: () => [{ id: 'bot-1', shares: declined }] }
    await expect(
      acceptBotShare({ ...value, bots }, accept('share-alice', 'acct-alice'))
    ).resolves.toBe(false)
    expect(mintOffer).not.toHaveBeenCalled()
    expect(putOffer).not.toHaveBeenCalled()

    expect(botSharedWithAccount(bots.list(), { botId: 'bot-1', accountId: 'acct-alice' })).toBe(
      false
    )
    const answer = { shareId: 'share-alice', accountId: 'acct-alice', answer: 'accepted' as const }
    expect(withBotShareAnswer(declined, answer, 9)).toBe(declined)

    const hello = connectorBots({
      getBots: () => [makeTestBot({ id: 'bot-1', shares: declined })]
    })
    expect(hello[0]?.sharedWith).toEqual([{ shareId: 'share-bob', email: 'bob@example.com' }])
  })

  it('names the team of a bot only while somebody has it, so its last hello leaves none behind', () => {
    const team = 'org_00000001-0000-4000-8000-000000000000'
    const told = (shares: BotShare[], viewOnlyShares: BotShare[] = []) =>
      connectorBots(
        { getBots: () => [makeTestBot({ id: 'bot-1', shares, viewOnlyShares })] },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => team
      )[0]?.sharedWithEveryoneOf
    const bob: BotShare = {
      kind: 'invite',
      shareId: 'share-bob',
      email: 'bob@example.com',
      addedAt: 1
    }
    expect([told([bob]), told([], [bob]), told([])]).toEqual([team, team, undefined])
  })
})

describe('invite resolved on the host', () => {
  const invite: BotShare = {
    kind: 'invite',
    shareId: 'share-carol',
    email: 'carol@example.com',
    addedAt: 1
  }
  const resolved = {
    kind: 'share_resolved' as const,
    deliveryId: 'd2',
    expiresAt: 10,
    conversation: { source: 'orca' as const, externalId: 'share-carol' },
    shareId: 'share-carol',
    botId: 'bot-1',
    email: 'carol@example.com',
    accountId: 'acct-carol'
  }
  function hostWith(listed: BotShare[], saved: BotShare[]) {
    const writes: (BotShare[] | undefined)[] = []
    const bots = {
      list: () => [{ id: 'bot-1', shares: listed }],
      update: async (
        _botId: string,
        edit: (bot: { shares?: BotShare[] }) => { shares?: BotShare[] }
      ) => {
        writes.push(edit({ shares: saved }).shares)
      }
    }
    return { bots, writes }
  }

  it('is refused, writing nothing, when the invite was removed before or during the write', async () => {
    const removedBefore = hostWith([], [])
    await expect(
      resolveBotShareInvite(removedBefore.bots, resolved, async () => true)
    ).resolves.toBe(false)
    expect(removedBefore.writes).toEqual([])
    const removedDuring = hostWith([invite], [])
    await expect(
      resolveBotShareInvite(removedDuring.bots, resolved, async () => true)
    ).resolves.toBe(false)
    expect(removedDuring.writes).toEqual([undefined])
  })
})

describe('a changed share list', () => {
  it('is said only once on disk, and a refused write leaves the person listed for a retry', async () => {
    const dirs: string[] = []
    const harness = await createBotHarness(makeTestBot({ id: 'bot-1' }), dirs)
    const saved = vi.fn()
    const flush = Promise.withResolvers<void>()
    harness.holdFlushes(flush.promise)
    const adding = harness.bots.update('bot-1', { shares })
    await vi.waitFor(() => expect(harness.flushes()).toBe(1))
    void harness.bots.sharesSaved().then(saved)
    await new Promise((resolve) => setImmediate(resolve))
    expect(saved).not.toHaveBeenCalled()
    flush.resolve()
    await adding
    await vi.waitFor(() => expect(saved).toHaveBeenCalled())

    const full = Promise.reject(new Error('disk full'))
    full.catch(() => {})
    harness.holdFlushes(full)
    await expect(harness.bots.update('bot-1', { shares: [] })).rejects.toThrow('disk full')
    expect(harness.bot().shares).toEqual(shares)
    dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  it('never calls an email that went out unsent, though the disk refuses its mark', async () => {
    const dirs: string[] = []
    const harness = await createBotHarness(makeTestBot({ id: 'bot-1' }), dirs)
    const runtime = {
      parts: {
        bots: {
          records: harness.bots,
          getConnectorCloud: () => ({
            signedInAccount: () => 'acct-owner',
            sharesHeld: async (ids: string[]) => ids
          }),
          botCloudAuth: async () => {
            // The mail is out; from here on nothing more reaches the disk.
            const full = Promise.reject(new Error('disk full'))
            full.catch(() => {})
            harness.holdFlushes(full)
            return { status: 'ok', value: true }
          }
        }
      }
    }
    const add = BOT_TEAM_SHARES_METHODS.find((method) => method.name === 'bots.teamShares.add')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset the handler reads.
    const context = { runtime } as unknown as RpcContext
    const emails = ['dora@example.com']
    const answer = await add.handler({ botId: 'bot-1', emails }, context)
    const marked = [{ email: 'dora@example.com', emailedAt: expect.any(Number) }]
    expect(answer).toMatchObject({ bot: { shares: marked } })
    await harness.bots.sharesSaved()
    expect(harness.bot().shares).toMatchObject(marked)
    dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  it('names the bot without its email address to a view-only invitee, and as written to a full one', async () => {
    const dirs: string[] = []
    const name = 'Scout for bob@example.com'
    const harness = await createBotHarness(makeTestBot({ id: 'bot-1', name }), dirs)
    const mailed: unknown[] = []
    setMainHttpClient({
      fetch: async (_url, init) => {
        mailed.push(JSON.parse(String(init?.body)))
        return Response.json({ sent: true })
      },
      proxySession: () => null
    })
    const runtime = {
      parts: {
        bots: {
          records: harness.bots,
          getConnectorCloud: () => ({
            signedInAccount: () => 'acct-owner',
            sharesHeld: async (ids: string[]) => ids
          }),
          botCloudAuth: async (send: (token: string, url: string) => Promise<boolean>) => ({
            status: 'ok',
            value: await send('token', 'https://cloud.example.com')
          })
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset the handler reads.
    const context = { runtime } as unknown as RpcContext
    const addViewOnly = BOT_TEAM_SHARES_METHODS.find(
      (method) => method.name === 'bots.teamShares.addViewOnly'
    )!
    const add = BOT_TEAM_SHARES_METHODS.find((method) => method.name === 'bots.teamShares.add')!
    try {
      await addViewOnly.handler({ botId: 'bot-1', emails: ['dora@example.com'] }, context)
      await add.handler({ botId: 'bot-1', emails: ['erin@example.com'] }, context)
    } finally {
      setMainHttpClient(null)
      dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
    }
    expect(mailed).toMatchObject([
      { to: 'dora@example.com', agentName: 'Scout for …' },
      { to: 'erin@example.com', agentName: name }
    ])
  })

  it('mails a person whose share was registered late once, on Resend, and never after a removal', async () => {
    const dirs: string[] = []
    const harness = await createBotHarness(makeTestBot({ id: 'bot-1' }), dirs)
    const sharesHeld = vi.fn(async (_ids: string[]): Promise<string[]> => [])
    const mail = vi.fn(async () => ({ status: 'ok', value: true }))
    const cloud = { signedInAccount: () => 'acct-owner', sharesHeld }
    const records = harness.bots
    const runtime = {
      parts: { bots: { records, getConnectorCloud: () => cloud, botCloudAuth: mail } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset the handler reads.
    const context = { runtime } as unknown as RpcContext
    const addMethod = BOT_TEAM_SHARES_METHODS.find((entry) => entry.name === 'bots.teamShares.add')!
    const resendMethod = BOT_TEAM_SHARES_METHODS.find(
      (entry) => entry.name === 'bots.teamShares.resend'
    )!
    const add = (added: string[]) => addMethod.handler({ botId: 'bot-1', emails: added }, context)
    const resend = (shareId: string) =>
      resendMethod.handler({ botId: 'bot-1', shareId, emailOnly: true }, context)
    const register = async (email: string) => {
      const { shareId } = harness.bot().shares!.find((share) => share.email === email)!
      await resolveBotShareInvite(
        records,
        {
          kind: 'share_resolved',
          deliveryId: `resolved-${shareId}`,
          expiresAt: 2,
          conversation: { source: 'orca', externalId: shareId },
          botId: 'bot-1',
          shareId,
          email,
          accountId: `acct-${email}`
        },
        async () => true
      )
      return shareId
    }
    const emails = ['dora@example.com', 'erin@example.com', 'finn@example.com']
    await add(emails)
    const [dora, erin, finn] = [
      await register(emails[0]),
      await register(emails[1]),
      await register(emails[2])
    ]
    expect(mail).not.toHaveBeenCalled()

    // Two presses at once are one email, and once it is out there is nothing left to resend.
    sharesHeld.mockImplementation(async (ids) => ids)
    await expect(Promise.all([resend(dora), resend(dora)])).resolves.toMatchObject([
      { emailed: true },
      { emailed: true }
    ])
    expect(mail).toHaveBeenCalledTimes(1)
    await expect(resend(dora)).rejects.toThrow('no longer on the share list')

    // Removed while the press still waits for the cloud; an accepted share needs no email.
    sharesHeld.mockImplementation(async (ids) => {
      await records.update('bot-1', ({ shares: saved }) => ({
        shares: saved!
          .filter((share) => share.shareId !== erin)
          .map((share) => (share.shareId === finn ? { ...share, acceptedAt: 3 } : share))
      }))
      return ids
    })
    await expect(resend(erin)).resolves.toMatchObject({ emailed: false })
    await expect(resend(finn)).rejects.toThrow('no longer on the share list')
    expect(mail).toHaveBeenCalledTimes(1)

    // Registered while its email is on the way: mailed, so never offered again.
    sharesHeld.mockImplementation(async (ids) => ids)
    let gus = ''
    mail.mockImplementationOnce(async () => {
      gus = await register('gus@example.com')
      return { status: 'ok', value: true }
    })
    await add(['gus@example.com'])
    await expect(resend(gus)).rejects.toThrow('no longer on the share list')
    expect(mail).toHaveBeenCalledTimes(2)

    // Another change to the list, read before the email's mark, saves over it and waits for the disk.
    sharesHeld.mockImplementation(async () => [])
    await add(['hana@example.com'])
    const hana = await register('hana@example.com')
    sharesHeld.mockImplementation(async (ids) => ids)
    const flushes = harness.flushes()
    const disk = Promise.withResolvers<void>()
    let changing: Promise<unknown> = Promise.resolve()
    mail.mockImplementationOnce(async () => {
      harness.holdFlushes(disk.promise)
      const listRead = Promise.withResolvers<void>()
      changing = records.update('bot-1', ({ shares: saved }) => {
        listRead.resolve()
        // A color is written to the bot's home first, so the mark lands before this save.
        return { shares: [...saved!], avatarColor: '#aabbcc' }
      })
      await listRead.promise
      return { status: 'ok', value: true }
    })
    await resend(hana)
    await vi.waitFor(() => expect(harness.flushes()).toBeGreaterThan(flushes))
    await resend(hana).catch(() => {})
    disk.resolve()
    await changing
    expect(mail).toHaveBeenCalledTimes(3)

    // Declined before the press arrives: Resend never asks again; Share again does, owing no email.
    sharesHeld.mockImplementation(async () => [])
    await add(['ida@example.com'])
    const ida = await register('ida@example.com')
    await records.update('bot-1', ({ shares: saved }) => ({
      shares: [
        ...withBotShareAnswer(
          saved!,
          { shareId: ida, accountId: 'acct-ida@example.com', answer: 'declined' },
          4
        )
      ]
    }))
    const listed = () => harness.bot().shares!.find((share) => share.email === 'ida@example.com')!
    await expect(resend(ida)).rejects.toThrow('no longer on the share list')
    expect(listed()).toMatchObject({ shareId: ida, declinedAt: 4 })
    await resendMethod.handler({ botId: 'bot-1', shareId: ida }, context)
    expect(listed().shareId).not.toBe(ida)
    expect(listed()).not.toHaveProperty('unemailed')
    expect(mail).toHaveBeenCalledTimes(3)
    dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })
})
