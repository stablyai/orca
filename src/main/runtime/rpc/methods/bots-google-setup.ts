import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
// `bots.googleSetup.*`: a bot's Google setup run. The bot moves it from its chat; the owner's setup
// cards read it and answer it. An answer reaches the bot as a hidden card-answer turn, never a bubble.
import {
  GoogleSetupAnswer,
  GoogleSetupRead,
  GoogleSetupStart,
  GoogleSetupWrite
} from '../../../../shared/rpc-contract/google-setup-params'
import {
  googleSetupAwaitsKey,
  type GoogleSetupCard,
  type GoogleSetupRun
} from '../../../../shared/google/google-setup-run'
import { googleSetupBlocker } from '../../../../shared/google/google-setup-blocker'
import { googleBotAsk } from '../../../../shared/google/google-bot-connect-state'
import { botTurns } from '../../../bots/bot-automation-sessions'
import { hostGoogleBotState } from '../../../bots/bot-google-access'
import { BOT_TOKEN_ENDED, botOfToken } from '../../../bots/bot-of-caller'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import {
  recoverGoogleSetupCards,
  restoreGoogleSetupCard,
  rewriteGoogleSetupWaitingCard,
  writeGoogleSetupCards
} from '../../../google/google-setup-chat-cards'
import { googleSetupRuns, type GoogleSetupActor } from '../../../google/google-setup-runs'
import {
  callerSetupHome,
  joinRunningGoogleSetup,
  requireSetupHome,
  setupChatOf,
  tellSetupHome
} from './bots-setup-home'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { googleSetupKeyRefusedLine } from '../../../google/google-setup-key-download'
import { noWindowAnswersGoogleCards } from '../../../google/google-card-reach'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { requireSetupPageInAgentWorkspace } from '../../../google/google-setup-page-binding'
import { reconcileGoogleSetupFinishedOutside } from '../../../google/google-setup-finished-outside'
import { offerConnectorCard } from './bots-connector-offer'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import {
  applied,
  hostGoogle,
  keyMissing,
  ownerCardOnRefusal,
  OwnerCardRefusedError,
  savedGoogleSetup,
  refuseClientDoneWithoutKey,
  refuseUnfinishedDone,
  requireGoogleSetupRun,
  requireCurrentAnswer,
  requireUnchangedRun,
  startedIn
} from './bots-google-setup-write-checks'

/** The line the bot reads for an owner's card answer. */
export function googleSetupAnswerLine(card: GoogleSetupCard, values: readonly string[]): string {
  return `Card google-setup/${card} answered: ${values.join(', ')}`
}

/** The line the bot reads when its owner starts a setup from Orca. */
export function googleSetupStartLine(from: string, newApp?: true): string {
  const what = newApp ? 'Setup of a new Google app' : 'Google setup'
  return `${what} started by your owner (from ${from}). Run \`orca bot google-setup show\` and carry on from there.`
}

/** The run's bot, named by its run's token, and who is asking. A bot reaches only its own; anything a
 *  CLI sends counts as a bot, since an agent can leave its token off. */
export function whose(
  params: { botToken?: string; callerSessionId?: string; botId?: string },
  context: RpcContext
): { botId: string; actor: GoogleSetupActor } {
  const { runtime } = context
  runtime.bots.assertEnabled()
  if (params.callerSessionId && runtime.lookAround.botOfLook(params.callerSessionId)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  const caller = botOfToken(runtime, params.botToken, context.pairedDeviceId)
  if (caller.kind === 'ended') {
    throw new InvalidArgumentError(BOT_TOKEN_ENDED)
  }
  if (caller.kind === 'bot') {
    const { bot } = caller
    if (params.botId && params.botId !== bot.id) {
      throw new InvalidArgumentError('A bot can only work on its own Google setup.')
    }
    return { botId: bot.id, actor: 'bot' }
  }
  if (!params.botId) {
    throw new InvalidArgumentError("Run this from a bot's chat, or name the bot.")
  }
  if (!runtime.bots.list().some((entry) => entry.id === params.botId)) {
    throw new InvalidArgumentError('No such bot.')
  }
  return { botId: params.botId, actor: isAgentRpcCaller(context.caller) ? 'bot' : 'owner' }
}

const chatOf = (runtime: OrcaRuntimeService, botId: string): string | undefined =>
  setupChatOf(runtime, 'google', botId)

/** A card answer: the run changes, the cards follow, and the bot reads it as its next turn. */
export async function answerGoogleSetupCard(
  runtime: OrcaRuntimeService,
  botId: string,
  actor: GoogleSetupActor,
  card: GoogleSetupCard,
  values: string[],
  runId: string,
  copy?: number
): Promise<GoogleSetupRun> {
  // A run an older build started has no Home: refused before the answer changes it.
  await requireSetupHome('google', botId)
  const existing = googleSetupRuns().get(botId)
  // The key may already be imported when the path card is reissued in this run.
  const importing = actor === 'owner' && card === 'path' && values[0] === 'import'
  requireCurrentAnswer(existing, runId, card, values, importing ? undefined : copy)
  // An import past the key changes nothing: bring the waiting card back instead of waking the bot.
  if (importing && existing?.state === 'running' && !googleSetupAwaitsKey(existing)) {
    rewriteGoogleSetupWaitingCard(chatOf(runtime, botId), existing)
    return savedGoogleSetup(googleSetupRuns().get(botId) ?? existing, botId)
  }
  const { prev, run } = applied(botId, actor, { action: 'answer', card, values })
  const written = writeGoogleSetupCards(chatOf(runtime, botId), prev, run)
  // The services card now asks the owner; their answer to it wakes the bot, so it can't start early.
  if (written.some((ref) => ref.card === 'services')) {
    return savedGoogleSetup(run, botId)
  }
  await tellSetupHome(runtime, 'google', botId, googleSetupAnswerLine(card, values), run.id)
  return run
}

/** The run with where it's stuck and the owner's buttons, from this host's Google and the bot's turn. */
export async function withBlocker(context: RpcContext, botId: string, read: GoogleSetupRun | null) {
  const google = await hostGoogle()
  const chat = chatOf(context.runtime, botId)
  const current = googleSetupRuns().get(botId)
  recoverGoogleSetupCards(chat, current)
  const run = reconcileGoogleSetupFinishedOutside(
    current?.id === read?.id ? current : read,
    google,
    chat
  )
  const blocker = googleSetupBlocker({
    run,
    google,
    botTurnRunning: chat ? botTurns.running(chat) : null,
    now: Date.now()
  })
  // While client is open, so the bot sees a missed download before it marks the step done.
  const client = run?.steps.client?.status
  const open = run?.state === 'running' && (client === 'active' || client === 'needs-user')
  return savedGoogleSetup({ run, blocker, keyMissing: open && keyMissing(run, google) }, botId)
}

/** Orca's reading that the key didn't arrive: the owner's card offers recovery, and the bot hears why. */
export async function recordGoogleSetupKeyMissed(
  runtime: OrcaRuntimeService,
  botId: string,
  runId: string,
  reason: string
): Promise<void> {
  await requireSetupHome('google', botId)
  const current = googleSetupRuns().get(botId)
  if (current?.id !== runId || !googleSetupAwaitsKey(current)) {
    return
  }
  const { prev, run } = applied(botId, 'owner', { action: 'key-missed', reason })
  writeGoogleSetupCards(chatOf(runtime, botId), prev, run)
  await tellSetupHome(runtime, 'google', botId, googleSetupKeyRefusedLine(reason), run.id)
}

/** A bot's start when Google's app is already on this host: its Connect card, or a line, instead of a
 *  setup; `routed` names which. Null runs the setup: no app here yet, or one already running resumes. */
export type GoogleSetupStartRouted = { routed: 'offer' | 'on' | 'server'; message: string }

async function routeBotStart(
  context: RpcContext,
  botId: string,
  callerSessionId: string | undefined
): Promise<GoogleSetupStartRouted | null> {
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot || googleSetupRuns().get(botId)?.state === 'running') {
    return null
  }
  const state = await hostGoogleBotState(bot)
  if (state.host === 'no-app') {
    return null
  }
  const ask = googleBotAsk(state, {
    from: 'start',
    headless: noWindowAnswersGoogleCards(context.runtime),
    botName: bot.name
  })
  if (ask.kind === 'card') {
    // The chat it ran from only when that is this bot's; the session id names, it never authorizes.
    const sessionId =
      callerSessionId && botOfSession(context.runtime.bots, callerSessionId)?.id === botId
        ? callerSessionId
        : undefined
    if (!sessionId) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    const card = await offerConnectorCard(
      context.runtime,
      sessionId,
      bot,
      { botId, source: 'google' },
      ask.message
    )
    if (!card.shown) {
      // No card to wait on: an error, so nothing reads this as an offer the owner can answer.
      throw new InvalidArgumentError(card.message)
    }
    return { routed: 'offer', message: card.message }
  }
  return { routed: ask.kind, message: ask.message }
}

export const GOOGLE_SETUP_METHODS = [
  defineMethod({
    name: 'bots.googleSetup.read',
    permission: 'workspace',
    share: 'not-shared',
    params: GoogleSetupRead,
    handler: async (params, context) => {
      const { botId } = whose(params, context)
      await googleSetupRuns().load()
      return withBlocker(context, botId, googleSetupRuns().get(botId))
    }
  }),
  defineMethod({
    name: 'bots.googleSetup.write',
    permission: 'workspace',
    share: 'not-shared',
    params: GoogleSetupWrite,
    handler: async (params, context) => {
      await googleSetupRuns().load()
      const { botId, actor } = whose(params, context)
      if (actor === 'bot' && params.change.action === 'start' && !params.change.newApp) {
        const routed = await routeBotStart(context, botId, params.callerSessionId)
        if (routed) {
          return routed
        }
      }
      if (actor === 'bot') {
        const checked = googleSetupRuns().get(botId)
        await ownerCardOnRefusal(context.runtime, botId, async () => {
          if (params.change.action === 'done') {
            await refuseUnfinishedDone(checked)
          }
          await refuseClientDoneWithoutKey(botId, checked, params.change)
        })
        requireUnchangedRun(botId, checked)
      }
      requireSetupPageInAgentWorkspace(context.runtime, botId, params.change)
      const change = await startedIn(context, botId, params)
      const { prev, run } = await ownerCardOnRefusal(
        context.runtime,
        botId,
        () => applied(botId, actor, change),
        // Not the bot's own mistakes, such as a value no card has.
        (error) => error instanceof OwnerCardRefusedError
      )
      writeGoogleSetupCards(chatOf(context.runtime, botId), prev, run)
      await googleSetupRuns().requireSaved(botId)
      return withBlocker(context, botId, run)
    }
  }),
  defineMethod({
    name: 'bots.googleSetup.answer',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: GoogleSetupAnswer,
    handler: async ({ botId, card, values, runId, copy }, context) => {
      // Card buttons run in the owner's Orca; an agent's CLI never answers for them.
      if (isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Only your owner answers setup cards, in Orca.')
      }
      const { actor } = whose({ botId }, context)
      const expected = await requireGoogleSetupRun(context, botId, runId)
      const run = await answerGoogleSetupCard(
        context.runtime,
        botId,
        actor,
        card,
        values,
        expected,
        copy
      )
      // With where it's stuck now, so the card never pairs this run with the last one's buttons.
      return withBlocker(context, botId, run)
    }
  }),
  defineMethod({
    name: 'bots.googleSetup.start',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: GoogleSetupStart,
    handler: async ({ botId, from, newApp }, context) => {
      // Set up Google is a button in the owner's Orca; a bot starts its own run with the CLI.
      if (isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Only your owner starts Google setup from Orca.')
      }
      await googleSetupRuns().load()
      const { actor } = whose({ botId }, context)
      const current = googleSetupRuns().get(botId)
      const home = callerSetupHome(context, botId)!
      joinRunningGoogleSetup(botId, home)
      // Pressing it again goes back to the setup already running, rather than starting over.
      if (current?.state === 'running' && (!newApp || current.newApp)) {
        const existing = googleSetupRuns().get(botId) ?? current
        // Past the key only the owner's sign-in is left: bring its card back into view.
        if (googleSetupAwaitsKey(existing)) {
          restoreGoogleSetupCard(chatOf(context.runtime, botId), existing)
        } else {
          rewriteGoogleSetupWaitingCard(chatOf(context.runtime, botId), existing)
        }
        return savedGoogleSetup({ run: googleSetupRuns().get(botId) ?? existing }, botId)
      }
      // The person clicks until the owner answers the path card, in the Home of whoever pressed it.
      const { run } = applied(botId, actor, { action: 'start', mode: 'unchosen', newApp, home })
      const line = googleSetupStartLine(from, newApp)
      await tellSetupHome(context.runtime, 'google', botId, line, run.id)
      const latest = googleSetupRuns().get(botId)
      // An import chained to this start must never use a replacement run's ID.
      if (latest?.id !== run.id) {
        return { run }
      }
      restoreGoogleSetupCard(chatOf(context.runtime, botId), latest)
      return savedGoogleSetup({ run: googleSetupRuns().get(botId) ?? latest }, botId)
    }
  })
]
