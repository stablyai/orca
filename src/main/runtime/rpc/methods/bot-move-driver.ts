// The order of a bot's move, on the desktop that is one of its two computers. The bot works on while it is
// copied, then rests for the last copy, and goes only once nothing changed since. Each computer keeps what it
// did on disk and ends the move by the cloud's word, so this may stop anywhere.
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import { BotMoveStepReply, type BotMoveStep } from '#shared/rpc-contract/bot-move-step'
import type { BotMoveProgress, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../../updater/lifecycle/chat-move-install-hold'
import type { RpcContext } from '../core'
import { endHandOver, expectHandOver, type LocalStep } from './bot-move-hand-over'
import { hideBotMove, showBotMove } from './bot-move-runs'
import { moveBotChats, type Local as LocalChat } from './chat-move-driver'
import { readMove, withOwnerOffer, withRemoteHost } from './chat-move-remote'
import { sendBotFolder, transferStep } from './chat-move-transfer'

type Result = Extract<BotMoveProgress, { result: string }>
/** Nobody here knows who has the bot. `hear` asks both computers once more: one may never answer again. */
type Unknown = { hear: () => Promise<Result | null> }
type Reason = Extract<Result, { result: 'stayed' }>['reason']
/** "Nothing changed" is good this long: then the bot is compared again before it is given away. */
const UNCHANGED_MS = 5_000
const ASK_AGAIN_MS = 1_000
/** The longest between two tries while nothing changes. */
const TRY_AGAIN_MS = 15_000
/** The longest that a bot rests in one try. 0.2 to 3.6 s were measured, and 15 s for 69 MB that all changed
 *  again at 50 Mbit/s: the 200 MB that may come along take 45 s. */
const REST_MS = 60_000
/** Then nobody here knows who has it, and an update of Orca waits no longer. */
const ENDING_MS = 60_000
type Phase = Extract<BotMoveProgress, { phase: string }>['phase']
/** These go away without the person, or show in the bot itself: the move begins again, and says meanwhile what
 *  it waits for. 'cancelled' without Cancel: the old computer called it off. */
const AGAIN: Readonly<Record<string, Phase | null>> = {
  changed: null,
  cancelled: null,
  busy: 'works',
  mail: 'works',
  rewind: 'works',
  command: 'works',
  offline: 'offline',
  bot_move_unreachable: 'cloud',
  bot_move_changed: null,
  bot_move_other_account: null
}

class Stopped extends Error {
  constructor(
    readonly reason: Reason,
    readonly detail?: string
  ) {
    super(reason)
  }
}

type Late = { reason: 'offline' }
/** `work`, or that it was not heard in time. What it began goes on. */
async function inTime<T>(work: Promise<T>, signal: AbortSignal): Promise<T | Late> {
  const late = Promise.withResolvers<Late>()
  const stop = () => late.resolve({ reason: 'offline' })
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) {
    stop()
  }
  return Promise.race([work, late.promise]).finally(() => signal.removeEventListener('abort', stop))
}

/** The offer is over, and the old computer ends the move by itself. */
const isOfferOver = (reply: object | null): boolean =>
  reply !== null && 'reason' in reply && reply.reason === 'cancelled'

const refusal = (reply: BotMoveStepReply, at: 'source' | 'target' = 'source') =>
  'reason' in reply
    ? new Stopped(reply.reason, reply.reason === 'disk' ? at : undefined)
    : new Stopped('invalid', 'refused' in reply ? reply.refused : undefined)

/** Null: nobody knows yet. */
function endedWith(reply: BotMoveStepReply, leftOut: string[]) {
  if (!('state' in reply)) {
    return null
  }
  return reply.state === 'gone'
    ? ({ result: 'moved', leftOut, left: reply.left } as const)
    : ('here' as const)
}

function newMove(
  { botId, from, offer, sourceLabel }: BotMoveStart,
  ids: { here: string; remote: string; account: string; taker?: string }
): BotMoveIdentity {
  const { here, remote, account, taker } = ids
  return {
    moveId: randomUUID(),
    botId,
    installationId: from ? remote : here,
    targetInstallationId: from ? here : remote,
    account,
    ...(offer && taker
      ? {
          taker: {
            account: taker,
            offerId: offer.id,
            orgId: offer.orgId,
            orgName: offer.orgName,
            ownerName: offer.ownerName,
            computer: sourceLabel
          }
        }
      : {})
  }
}

async function driveBotMove(
  ctx: RpcContext,
  params: BotMoveStart,
  tell: (progress: BotMoveProgress) => void,
  /** Cancel. */
  signal: AbortSignal,
  local: { step: LocalStep; chat: LocalChat }
): Promise<Result | Unknown> {
  const { botId, from, to, offer } = params
  let taker: string | undefined
  const here = await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot())
  // Counted over all tries: the new computer takes no older copy, and is sent only what changed since.
  const copies: { last: number; there?: number } = { last: 0 }

  const call = async (
    env: string | null,
    step: BotMoveStep,
    active: AbortSignal,
    keepOpen?: (close: () => void) => void
  ): Promise<BotMoveStepReply> => {
    if (active.aborted) {
      // What a try left behind when it ended begins nothing more.
      return { reason: 'offline' }
    }
    return env
      ? readMove(env, 'botMove.step', step, BotMoveStepReply, active, keepOpen)
      : inTime(local.step(ctx, step, active), active)
  }

  /** What it waited for after the last try, and how many in a row never got to rest the bot. */
  let waits: Phase | null = null
  let idle = 0
  /** The one that both computers are signed in to, or why the bot stays. Null: one wasn't heard. */
  const sharedAccount = async (
    remote: string,
    active: AbortSignal
  ): Promise<string | Result | null> => {
    const [its, there] = await Promise.all([
      call(from, { action: 'account', installationId: from ? remote : here }, active),
      call(to, { action: 'account', installationId: from ? here : remote }, active)
    ])
    if (!('account' in its) || !('account' in there)) {
      const { reason, detail } = refusal('account' in its ? there : its)
      return reason === 'offline' ? null : { result: 'stayed', reason, detail }
    }
    if (!its.account || !there.account) {
      return { result: 'stayed', reason: 'signed-out', detail: its.account ? 'target' : 'source' }
    }
    taker = offer && there.account
    return its.account === (offer?.ownerId ?? there.account)
      ? its.account
      : { result: 'stayed', reason: 'account' }
  }

  /** Null: something came in between, and it begins again. */
  const attempt = async (
    remote: string,
    account: string,
    connected: AbortSignal,
    tries: number
  ): Promise<Result | Unknown | null> => {
    const move = newMove(params, { here, remote, account, taker })
    const tooLong = new AbortController()
    const active = AbortSignal.any([connected, tooLong.signal])
    let rests: NodeJS.Timeout | undefined
    const say = (phase: Phase) => tell({ phase, tries })
    let isPaused = false
    const look = async () => {
      const seen = await call(
        from,
        { action: 'look', installationId: move.installationId, botId },
        active
      )
      if (!('sessionIds' in seen)) {
        throw refusal(seen)
      }
      isPaused = seen.paused
      return seen
    }
    let leftOut: string[] = []
    const copyFolder = async (sessionIds: string[]) => {
      const copy = ++copies.last
      // A disk that hangs must not keep the bot at rest. Only this function opens and takes, so what is left
      // behind here can do neither.
      const sent = await inTime(
        sendBotFolder(
          transferStep.bind(null, ctx),
          { move, copy, since: copies.there, sessionIds },
          { from, to },
          active
        ),
        active
      )
      if ('reason' in sent) {
        // Which copy is there is no longer sure.
        copies.there = undefined
        const path = 'path' in sent ? sent.path : undefined
        // Only the new computer names what it is too old for. Without a name, the paired one is.
        const isThere = sent.reason === 'needs-update' ? path : sent.reason === 'disk' && !path
        throw new Stopped(sent.reason, isThere ? 'target' : path)
      }
      leftOut = sent.leftOut
      copies.there = copy
    }
    let mayBeLocked = false
    let offerEnded = false
    let sessionIds: string[] = []
    let release: (() => void) | undefined
    /** Waits without a limit until the bot rests, and locks it. */
    const quiet = async () => {
      for (;;) {
        const { works, asks } = await look()
        if (!works) {
          mayBeLocked = true
          rests = setTimeout(() => tooLong.abort(), REST_MS)
          let close: (() => void) | undefined
          // From here to the end of the try: an update in between would leave the bot locked.
          const locked = await holdChatMoveInstall(botId, () =>
            call(
              from,
              { action: 'lock', move, label: params.targetLabel },
              active,
              (stop) => (close = stop)
            )
          )
          if ('state' in locked) {
            release = close
            say('moving')
            sessionIds = (await look()).sessionIds
            return sessionIds
          }
          clearTimeout(rests)
          close?.()
          if (!('reason' in locked) || locked.reason !== 'busy') {
            throw refusal(locked)
          }
          // It said so without a lock.
          mayBeLocked = false
          releaseChatMoveInstall(botId)
        }
        say(asks ? 'asks' : works ? 'works' : 'message')
        await delay(ASK_AGAIN_MS, undefined, { signal: active })
      }
    }
    /** It is the new owner's now, who reads nothing on the old computer any more. That one asks the cloud. */
    let isTheirs = false
    /** From here on either computer may have it. */
    const give = async () => {
      if (!offer) {
        await expectHandOver(ctx, { move, from, to, at: Date.now() })
      }
      const opened = await call(from, { action: 'open', move }, active)
      if (!('state' in opened) || opened.state !== 'open') {
        throw 'state' in opened ? new Stopped('changed') : refusal(opened)
      }
      for (;;) {
        const at = Date.now()
        const compared = await call(from, { action: 'compare', move }, active)
        if (!('changed' in compared)) {
          throw refusal(compared)
        }
        const { files, records } = compared.changed
        if (files.length + records.length > 0) {
          await copyFolder(sessionIds)
          continue
        }
        if (Date.now() - at > UNCHANGED_MS) {
          continue
        }
        const taken = await call(to, { action: 'take', move }, active)
        if ('answer' in taken && taken.answer !== 'absent') {
          isTheirs = offer !== undefined && taken.answer === 'arrived'
          return
        }
        const isNo = 'reason' in taken && taken.reason !== 'offline'
        if (isNo || ('refused' in taken && taken.refused !== 'not_yet')) {
          throw refusal(taken, 'target')
        }
        const now = await call(from, { action: 'hear', move }, active)
        if ('state' in now && now.state !== 'open') {
          return
        }
        await delay(ASK_AGAIN_MS, undefined, { signal: active })
      }
    }

    // The chats' own move knows no reason but its own.
    let refused: unknown
    const quietOrWhy = () =>
      quiet().catch((error: unknown) => {
        refused = error
        throw error
      })

    let why = new Stopped('changed')
    try {
      say(waits && waits !== 'offline' ? waits : 'copying')
      const seen = await look()
      const room = await call(to, { action: 'arrive', move, bot: seen.bot }, active)
      if (!('answer' in room)) {
        throw refusal(room, 'target')
      }
      // What an earlier try left there.
      copies.there = room.copy
      copies.last = Math.max(copies.last, room.copy ?? 0)
      await copyFolder(seen.sessionIds)
      const chats = await inTime(
        moveBotChats(
          ctx,
          { ...params, botMove: move.moveId, sessionIds: seen.sessionIds },
          { local: here, remote },
          active,
          local.chat,
          quietOrWhy
        ),
        active
      )
      if (refused) {
        throw refused
      }
      if ('reason' in chats) {
        throw new Stopped(chats.reason)
      }
      if (chats.stopped) {
        throw new Stopped(chats.stopped, chats.detail)
      }
      await copyFolder(sessionIds)
      await give()
    } catch (error) {
      why = tooLong.signal.aborted
        ? // As after a message: it goes on here, and the next try sends only what is still missing.
          new Stopped('changed')
        : error instanceof Stopped
          ? error
          : new Stopped(signal.aborted ? 'cancelled' : active.aborted ? 'offline' : 'invalid')
      if (!(error instanceof Stopped) && !active.aborted) {
        console.warn('[bots] could not move a bot', error)
      }
    }
    clearTimeout(rests)
    const ending = AbortSignal.timeout(ENDING_MS)
    const giveUp = async (active: AbortSignal) => {
      const reply = await call(to, { action: 'give-up', move }, active).catch(() => null)
      return reply && 'answer' in reply ? reply.answer : null
    }
    try {
      if (isTheirs) {
        return { result: 'moved', leftOut }
      }
      // Whoever was first at the cloud: a bot that was taken in time has moved, whatever failed here.
      if (mayBeLocked) {
        say('ending')
        const callOff = async (active: AbortSignal) => {
          // A fault there says as little as silence.
          const ended = await call(from, { action: 'call-off', move }, active).catch(() => null)
          offerEnded = offer !== undefined && isOfferOver(ended)
          if (!offer && ended && 'state' in ended) {
            await endHandOver(ctx, move.moveId, ended.state === 'gone', local.step)
          }
          return ended && endedWith(ended, leftOut)
        }
        let ended = await callOff(ending)
        while (!ended && !offerEnded && !ending.aborted) {
          // The connection may come back.
          await delay(ASK_AGAIN_MS, undefined, { signal: ending }).catch(() => {})
          ended = await callOff(ending)
        }
        if (offerEnded) {
          const there = await giveUp(ending)
          if (there === 'arrived') {
            return { result: 'moved', leftOut, left: null }
          }
          ended = there === 'cancelled' ? 'here' : null
        }
        if (!ended) {
          say('unknown')
          return {
            hear: async () => {
              const soon = AbortSignal.timeout(ENDING_MS)
              const [its, there] = await Promise.all([callOff(soon), giveUp(soon)])
              if (its && its !== 'here') {
                return its
              }
              if (!offer && !its && (there === 'arrived' || there === 'cancelled')) {
                await endHandOver(ctx, move.moveId, there === 'arrived', local.step)
              }
              if (there === 'arrived') {
                return { result: 'moved', leftOut, left: null }
              }
              const reason = signal.aborted || offerEnded ? 'cancelled' : 'offline'
              return its || there === 'cancelled' ? { result: 'stayed', reason } : null
            }
          }
        }
        if (ended !== 'here') {
          return ended
        }
      }
    } finally {
      release?.()
      releaseChatMoveInstall(botId)
    }
    // Before the lock only the offer's end is said so. After it a message can be why, and then it begins again.
    const isOver = offerEnded || (offer && !mayBeLocked && why.reason === 'cancelled')
    const next = AGAIN[why.reason === 'invalid' ? (why.detail ?? '') : why.reason]
    if (signal.aborted || isOver || next === undefined) {
      await giveUp(ending)
      const reason = signal.aborted || isOver ? 'cancelled' : why.reason
      return { result: 'stayed', reason, ...(why.detail ? { detail: why.detail } : {}) }
    }
    waits = why.reason === 'mail' && isPaused ? 'paused' : next
    idle = mayBeLocked ? 0 : idle + 1
    return null
  }

  let result: Result | Unknown | null = null
  const paired = (from ?? to)!
  for (let tries = 1; !result;) {
    const answer = await withRemoteHost(paired, here, signal, async (remote, active) => {
      if (remote !== params.installationId) {
        return { reason: 'wrong-host' as const }
      }
      const account = await sharedAccount(remote, active)
      if (typeof account !== 'string') {
        result = account
        return { reason: 'offline' as const }
      }
      result = await attempt(remote, account, active, tries++)
      return null
    })
    if (signal.aborted) {
      return result ?? { result: 'stayed', reason: 'cancelled' }
    }
    if (!result && answer) {
      if (answer.reason !== 'offline') {
        return { result: 'stayed', reason: answer.reason }
      }
      const root = getRuntimeEnvironmentRegistryRoot()
      // Also the computer of a shared bot, which no list of paired ones has.
      if (!(await resolveEnvironment(root, paired).catch(() => null))) {
        return { result: 'stayed', reason: 'wrong-host' }
      }
      waits = 'offline'
      idle++
    }
    if (!result) {
      if (waits) {
        tell({ phase: waits, tries })
      }
      const ms = Math.min(ASK_AGAIN_MS * 2 ** idle, TRY_AGAIN_MS)
      await delay(ms, undefined, { signal }).catch(() => {})
    }
  }
  return result
}

/** By bot. A move goes on when the window that asked for it closes. */
const running = new Map<string, { run: string; cancel: AbortController }>()

/** Only a person's own window, never a bot, a worker or a command line, moves a bot or stops that. */
const isOwnWindow = (ctx: RpcContext) => ctx.caller?.kind === 'desktop'

/** By run, not by bot: a window may still show the last one while another has begun. */
export function cancelBotMove(ctx: RpcContext, run: string): void {
  if (!isOwnWindow(ctx)) {
    return
  }
  const move = running.values().find((each) => each.run === run)
  if (move) {
    move.cancel.abort()
  } else {
    hideBotMove(run)
  }
}

export async function startBotMove(
  ctx: RpcContext,
  params: BotMoveStart,
  tell: (progress: BotMoveProgress) => void,
  local: { step: LocalStep; chat: LocalChat }
): Promise<Result> {
  const { botId, from, to, offer } = params
  if (!isOwnWindow(ctx) || !!from === !!to || (offer && !from)) {
    return { result: 'stayed', reason: 'unsupported' }
  }
  if (running.has(botId)) {
    return { result: 'stayed', reason: 'busy' }
  }
  const cancel = new AbortController()
  const run = randomUUID()
  running.set(botId, { run, cancel })
  const say = (progress: BotMoveProgress) => {
    showBotMove({ ...params, run, progress })
    tell(progress)
  }
  const end = (result: Result) => {
    // That the owner took it back is news to who said yes. Their own Cancel isn't.
    showBotMove({ ...params, run, progress: result }, offer && !cancel.signal.aborted)
    return result
  }
  // From its first moment on, every window shows it and can call it off.
  say({ phase: 'copying', tries: 1 })
  try {
    // Without the window's connection: what a step holds on to would end with it.
    const own = { ...ctx, signal: undefined, connectionId: undefined }
    const drive = async () => {
      let last = await driveBotMove(own, params, say, cancel.signal, local)
      while ('hear' in last) {
        await delay(TRY_AGAIN_MS)
        last = (await last.hear()) ?? last
      }
      return last
    }
    const last = await (from && offer
      ? withOwnerOffer(
          from,
          { botId, offerId: offer.id, installationId: params.installationId },
          drive
        )
      : drive())
    return end(last)
  } catch (error) {
    console.warn('[bots] could not move a bot', error)
    return end({ result: 'stayed', reason: 'invalid' })
  } finally {
    releaseChatMoveInstall(botId)
    running.delete(botId)
  }
}
