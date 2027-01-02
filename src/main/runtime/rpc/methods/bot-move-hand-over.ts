// After a move, the desktop that drove it takes the bot's sign-ins along. What is still to do is on disk from
// before the bot may go, so a stop or a lost connection in between only makes it later.
import { setTimeout as delay } from 'node:timers/promises'
import type { BotHandOver } from '#shared/bots/move/bot-move'
import { BotMoveStepReply, type BotMoveStep } from '#shared/rpc-contract/bot-move-step'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { RpcContext } from '../core'
import { readMove, withRemoteHost } from './chat-move-remote'

export type LocalStep = (
  ctx: RpcContext,
  step: BotMoveStep,
  signal: AbortSignal
) => Promise<BotMoveStepReply>

/** The bot's first message there waits this long for its sign-ins. */
const FIRST_MS = 10_000
const ONE_MS = 60_000
const AGAIN_MS = 15_000
const LONGEST_MS = 300_000
/** One message takes 1 MiB, encoded. */
const PART_CHARS = 500_000
/** Then the other computer doesn't come back, and somebody has signed in again. */
const GIVEN_UP_MS = 30 * 24 * 60 * 60_000

const handOversOf = (ctx: RpcContext) => ctx.runtime.parts.bots.records.handOvers

/** Whether nothing is left to do. */
async function handOver(
  ctx: RpcContext,
  { move, from, to }: BotHandOver,
  step: LocalStep,
  signal: AbortSignal
): Promise<boolean> {
  const here = await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot())
  const done = await withRemoteHost((from ?? to)!, here, signal, async (_remote, active) => {
    const call = (env: string | null, each: BotMoveStep) =>
      env ? readMove(env, 'botMove.step', each, BotMoveStepReply, active) : step(ctx, each, active)
    const made = await call(to, { action: 'sign-in-key', move })
    if (!('key' in made)) {
      return false
    }
    if (made.key === null) {
      return true
    }
    const its = await call(from, { action: 'hand-over', move, key: made.key })
    if (!('sealed' in its)) {
      // It was called off, or the bot is back already.
      return 'state' in its && its.state === 'here'
    }
    const of = Math.ceil(its.sealed.length / PART_CHARS)
    let kept: string[] = []
    for (let part = 0; part < of; part++) {
      const sealed = its.sealed.slice(part * PART_CHARS, (part + 1) * PART_CHARS)
      const there = await call(to, { action: 'keep', move, sealed, part, of })
      if (!('kept' in there)) {
        return false
      }
      ;({ kept } = there)
    }
    const forgot = await call(from, { action: 'forget', move, kept })
    return 'kept' in forgot && its.isWhole
  })
  return done === true
}

async function tryOnce(
  ctx: RpcContext,
  row: BotHandOver,
  step: LocalStep,
  ms: number
): Promise<boolean> {
  const isDone = await handOver(ctx, row, step, AbortSignal.timeout(ms)).catch((error: unknown) => {
    console.warn('[bots] could not hand over the sign-ins of a bot that moved', error)
    return false
  })
  if (isDone) {
    await handOversOf(ctx).save(row.move.moveId)
  }
  return isDone
}

let running: Promise<void> | null = null

/** Goes on, less and less often, until nothing is left. */
export function handOverSignIns(ctx: RpcContext, step: LocalStep): Promise<void> {
  running ??= (async () => {
    for (let wait = AGAIN_MS; ; wait = Math.min(wait * 2, LONGEST_MS)) {
      for (const row of handOversOf(ctx).all()) {
        const isGivenUp = Date.now() - row.at > GIVEN_UP_MS
        await (isGivenUp ? handOversOf(ctx).save(row.move.moveId) : tryOnce(ctx, row, step, ONE_MS))
      }
      if (handOversOf(ctx).all().length === 0) {
        return
      }
      await delay(wait, undefined, { ref: false })
    }
  })()
    .catch((error: unknown) => console.warn('[bots] could not read what is left of a move', error))
    .finally(() => (running = null))
  return running
}

/** Before the bot may go. */
export const expectHandOver = (ctx: RpcContext, row: BotHandOver): Promise<void> =>
  handOversOf(ctx).save(row.move.moveId, row)

/** The move has ended, with the bot gone or not. */
export async function endHandOver(
  ctx: RpcContext,
  moveId: string,
  isGone: boolean,
  step: LocalStep
): Promise<void> {
  const row = handOversOf(ctx)
    .all()
    .find(({ move }) => move.moveId === moveId)
  if (!row) {
    return
  }
  if (!isGone) {
    return handOversOf(ctx).save(moveId)
  }
  if (!(await tryOnce(ctx, row, step, FIRST_MS))) {
    void handOverSignIns(ctx, step)
  }
}
