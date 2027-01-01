// The order of a bot's move, on the desktop that is one of its two computers. The bot works on while it is
// copied, then rests for the last copy, and goes only once nothing changed since. Each computer keeps what it
// did on disk and ends the move by the cloud's word, so this may stop anywhere.
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { BotMoveStepReply, type BotMoveStep } from '#shared/rpc-contract/bot-move-step'
import type { BotMoveProgress, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../../updater/lifecycle/chat-move-install-hold'
import type { RpcContext } from '../core'
import { moveBotChats, type Local as LocalChat } from './chat-move-driver'
import { readMove, withRemoteHost } from './chat-move-remote'
import { sendBotFolder, transferStep } from './chat-move-transfer'

type Result = Extract<BotMoveProgress, { result: string }>
type Reason = Extract<Result, { result: 'stayed' }>['reason']
type LocalStep = (
  ctx: RpcContext,
  step: BotMoveStep,
  signal: AbortSignal
) => Promise<BotMoveStepReply>

/** "Nothing changed" is good this long: then the bot is compared again before it is given away. */
const UNCHANGED_MS = 5_000
const ASK_AGAIN_MS = 1_000
/** Without a word from the new computer, or the cloud, the move is called off. */
const SILENT_MS = 60_000
/** Something came in between: the move begins again. 'cancelled' without Cancel: the old computer called it off. */
const AGAIN: ReadonlySet<string> = new Set([
  'changed',
  'busy',
  'mail',
  'rewind',
  'command',
  'cancelled'
])

class Stopped extends Error {
  constructor(
    readonly reason: Reason,
    readonly detail?: string
  ) {
    super(reason)
  }
}

const refusal = (reply: BotMoveStepReply) =>
  'reason' in reply
    ? new Stopped(reply.reason)
    : new Stopped('invalid', 'refused' in reply ? reply.refused : undefined)

async function driveBotMove(
  ctx: RpcContext,
  params: BotMoveStart,
  tell: (progress: BotMoveProgress) => void,
  /** Cancel. */
  signal: AbortSignal,
  local: { step: LocalStep; chat: LocalChat }
): Promise<Result> {
  const { botId, from, to } = params
  const here = await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot())
  // Counted over all tries: the new computer takes no older copy, and is sent only what changed since.
  const copies: { last: number; there?: number } = { last: 0 }
  const never = new AbortController().signal

  const call = async (
    env: string | null,
    step: BotMoveStep,
    active: AbortSignal,
    keepOpen?: (close: () => void) => void
  ): Promise<BotMoveStepReply> =>
    env
      ? readMove(env, 'botMove.step', step, BotMoveStepReply, active, keepOpen)
      : local.step(ctx, step, active)

  /** Null: something came in between, and it begins again. */
  const attempt = async (
    remote: string,
    active: AbortSignal,
    tries: number
  ): Promise<Result | null> => {
    const move = {
      moveId: randomUUID(),
      botId,
      installationId: from ? remote : here,
      targetInstallationId: from ? here : remote
    }
    const say = (phase: 'copying' | 'works' | 'asks' | 'moving' | 'ending') =>
      tell({ phase, tries })
    const look = async () => {
      const seen = await call(
        from,
        { action: 'look', installationId: move.installationId, botId },
        active
      )
      if (!('sessionIds' in seen)) {
        throw refusal(seen)
      }
      return seen
    }
    let leftOut: string[] = []
    const copyFolder = async (sessionIds: string[]) => {
      const copy = ++copies.last
      const sent = await sendBotFolder(
        transferStep.bind(null, ctx),
        { move, copy, since: copies.there, sessionIds },
        { from, to },
        active
      )
      if ('reason' in sent) {
        // Which copy is there is no longer sure.
        copies.there = undefined
        throw new Stopped(sent.reason, sent.path)
      }
      leftOut = sent.leftOut
      copies.there = copy
    }
    let mayBeLocked = false
    let sessionIds: string[] = []
    let release: (() => void) | undefined
    /** Waits without a limit until the bot rests, and locks it. */
    const quiet = async () => {
      for (;;) {
        const { works, asks } = await look()
        if (!works) {
          mayBeLocked = true
          const locked = await call(
            from,
            { action: 'lock', move },
            active,
            (stop) => (release = stop)
          )
          if ('state' in locked) {
            say('moving')
            sessionIds = (await look()).sessionIds
            return sessionIds
          }
          if (!('reason' in locked) || locked.reason !== 'busy') {
            throw refusal(locked)
          }
        }
        say(asks ? 'asks' : 'works')
        await delay(ASK_AGAIN_MS, undefined, { signal: active })
      }
    }
    /** From here on either computer may have it. */
    const give = async () => {
      const opened = await call(from, { action: 'open', move }, active)
      if (!('state' in opened) || opened.state !== 'open') {
        throw 'state' in opened ? new Stopped('changed') : refusal(opened)
      }
      let heard = Date.now()
      while (Date.now() - heard < SILENT_MS) {
        const at = Date.now()
        const compared = await call(from, { action: 'compare', move }, active)
        if (!('changed' in compared)) {
          throw refusal(compared)
        }
        const { files, records } = compared.changed
        if (files.length + records.length > 0) {
          await copyFolder(sessionIds)
          heard = Date.now()
          continue
        }
        if (Date.now() - at > UNCHANGED_MS) {
          continue
        }
        const taken = await call(to, { action: 'take', move }, active)
        if ('answer' in taken && taken.answer !== 'absent') {
          return
        }
        if ('refused' in taken && taken.refused !== 'not_yet') {
          throw refusal(taken)
        }
        if ('refused' in taken) {
          heard = Date.now()
        }
        const now = await call(from, { action: 'hear', move }, active)
        if ('state' in now && now.state !== 'open') {
          return
        }
        await delay(ASK_AGAIN_MS, undefined, { signal: active })
      }
      throw new Stopped('offline')
    }

    let why = new Stopped('changed')
    try {
      say('copying')
      const seen = await look()
      const room = await call(to, { action: 'arrive', move, bot: seen.bot }, active)
      if (!('answer' in room)) {
        throw refusal(room)
      }
      // What an earlier try left there.
      copies.there = room.copy
      copies.last = Math.max(copies.last, room.copy ?? 0)
      await copyFolder(seen.sessionIds)
      const chats = await moveBotChats(
        ctx,
        { ...params, botMove: move.moveId, sessionIds: seen.sessionIds },
        { local: here, remote },
        active,
        local.chat,
        quiet
      )
      if (chats.stopped) {
        throw new Stopped(chats.stopped, chats.sessionId)
      }
      await copyFolder(sessionIds)
      await give()
    } catch (error) {
      why =
        error instanceof Stopped
          ? error
          : new Stopped(signal.aborted ? 'cancelled' : active.aborted ? 'offline' : 'invalid')
      if (!(error instanceof Stopped) && !active.aborted) {
        console.warn('[bots] could not move a bot', error)
      }
    }
    try {
      // Whoever was first at the cloud: a bot that was taken in time has moved, whatever failed here.
      if (mayBeLocked) {
        say('ending')
        const ended = await call(from, { action: 'call-off', move }, never)
        if ('state' in ended && ended.state === 'gone') {
          return { result: 'moved', leftOut, left: ended.left }
        }
        if (!('state' in ended)) {
          // It goes on calling off by itself, and the new one asks the cloud: here nobody knows.
          return { result: 'unknown' }
        }
      }
    } finally {
      release?.()
    }
    if (signal.aborted || !AGAIN.has(why.reason)) {
      await call(to, { action: 'give-up', move }, never)
      const reason = signal.aborted ? 'cancelled' : why.reason
      return { result: 'stayed', reason, ...(why.detail ? { detail: why.detail } : {}) }
    }
    return null
  }

  let result: Result | undefined
  const answer = await withRemoteHost((from ?? to)!, here, signal, async (remote, active) => {
    for (let tries = 1; !result; tries++) {
      result = (await attempt(remote, active, tries)) ?? undefined
      if (!result) {
        await delay(ASK_AGAIN_MS, undefined, { signal: active }).catch(() => {})
      }
    }
    return result
  })
  return result ?? ('result' in answer ? answer : { result: 'stayed', reason: answer.reason })
}

/** By bot. A move goes on when the window that asked for it closes. */
const running = new Map<string, AbortController>()

export const cancelBotMove = (botId: string): void => running.get(botId)?.abort()

export async function startBotMove(
  ctx: RpcContext,
  params: BotMoveStart,
  tell: (progress: BotMoveProgress) => void,
  local: { step: LocalStep; chat: LocalChat }
): Promise<Result> {
  const { botId, from, to } = params
  if (ctx.caller?.kind !== 'desktop' || !!from === !!to) {
    return { result: 'stayed', reason: 'unsupported' }
  }
  if (running.has(botId)) {
    return { result: 'stayed', reason: 'busy' }
  }
  const cancel = new AbortController()
  running.set(botId, cancel)
  try {
    // An update in between would leave the bot locked.
    return await holdChatMoveInstall(botId, () =>
      driveBotMove(ctx, params, tell, cancel.signal, local)
    )
  } catch (error) {
    console.warn('[bots] could not move a bot', error)
    return { result: 'unknown' }
  } finally {
    releaseChatMoveInstall(botId)
    running.delete(botId)
  }
}
