// The checks a Google setup write passes before it applies: the key is in Orca, Google answers for
// every chosen service, and the run is still the one the checks read.
import {
  googleSetupRunActive,
  googleSetupAnswerCopy,
  googleSetupAwaitsKey,
  type GoogleSetupCard,
  type GoogleSetupRun
} from '#shared/google/google-setup-run'
import type { GoogleStatusView } from '#shared/google/google-connect-types'
import { googleSetupDoneRefusal, googleSetupKeyBlocker } from '#shared/google/google-setup-blocker'
import { savedBotGoogleAccess } from '../../../../../bots/connectors/bot-google-access'
import { resolveGoogleConnect } from '../../../../../google/google-connect-slot'
import { markGoogleSetupFinishedOutside } from '../../../../../google/google-setup-finished-outside'
import {
  GoogleSetupError,
  GoogleSetupOwnerCardError,
  googleSetupRuns,
  type GoogleSetupActor,
  type GoogleSetupChange
} from '../../../../../google/google-setup-runs'
import { rewriteGoogleSetupWaitingCard } from '../../../../../google/google-setup-chat-cards'
import { requireSetupPageInAgentWorkspace } from '../../../../../google/google-setup-page-binding'
import type { GoogleSetupWrite } from '#shared/rpc-contract/google-setup-params'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { sameBotHome } from '#shared/bots/chats/bot-home-of'
import {
  callerSetupHome,
  joinRunningGoogleSetup,
  OUTSIDE_AGENT_CHAT,
  requireSetupCaller,
  SETUP_HOME_NOT_YOURS,
  setupChatOf
} from '../chats/setup-home'

/** A change refused because only the owner's press on a card makes it, for the RPC caller. */
export class OwnerCardRefusedError extends InvalidArgumentError {}

/** A bot's change refused for want of the owner (`isOwnerRefusal`): their card goes back to the
 *  bottom of the chat. */
export async function ownerCardOnRefusal<T>(
  runtime: OrcaRuntimeService,
  botId: string,
  act: () => T | Promise<T>,
  isOwnerRefusal: (error: unknown) => boolean = () => true
): Promise<T> {
  try {
    return await act()
  } catch (error) {
    const run = isOwnerRefusal(error) ? googleSetupRuns().get(botId) : null
    if (run) {
      rewriteGoogleSetupWaitingCard(setupChatOf(runtime, 'google', botId), run)
    }
    throw error
  }
}

/** Applies a change and returns the run before and after it, for the cards it calls for. */
export function applied(
  botId: string,
  actor: GoogleSetupActor,
  change: GoogleSetupChange
): { prev: GoogleSetupRun | null; run: GoogleSetupRun } {
  const prev = googleSetupRuns().get(botId)
  try {
    return { prev, run: googleSetupRuns().apply(botId, actor, change) }
  } catch (error) {
    if (error instanceof GoogleSetupOwnerCardError) {
      throw new OwnerCardRefusedError(error.message)
    }
    if (error instanceof GoogleSetupError) {
      throw new InvalidArgumentError(error.message)
    }
    throw error
  }
}

/** This host's saved key and accounts, or null when Google isn't available here. */
export async function hostGoogle(): Promise<Pick<
  GoogleStatusView,
  'client' | 'accounts' | 'clientKey'
> | null> {
  const connect = await resolveGoogleConnect()
  if (!connect) {
    return null
  }
  const clientKey = await connect.clientCheck()
  return {
    client: await connect.client(),
    accounts: await connect.accounts(),
    ...(clientKey ? { clientKey } : {})
  }
}

/** Whether the setup's key isn't in Orca; no Google here means no key. */
export function keyMissing(
  run: GoogleSetupRun,
  google: Awaited<ReturnType<typeof hostGoogle>>
): boolean {
  return !google || googleSetupKeyBlocker(run, google) !== null
}

/** The bot marks client done only once the key reached Orca, so a missed download shows at once. */
async function refuseClientDoneWithoutKey(
  botId: string,
  run: GoogleSetupRun | null,
  change: GoogleSetupChange
): Promise<void> {
  if (change.action !== 'step' || change.step !== 'client' || change.status !== 'done' || !run) {
    return
  }
  // A stopped or finished run takes no step; the write's own apply says why.
  if (!googleSetupRunActive(run)) {
    return
  }
  if (keyMissing(run, await hostGoogle())) {
    // The bot is past Download JSON: the key went missing, so the owner's card offers the recovery.
    // Once: a bot asking again must not make a new change (and a new card) each time. Only on the
    // run it checked: the owner may have stopped or replaced it meanwhile.
    const current = googleSetupRuns().get(botId)
    if (current?.id === run.id && googleSetupRunActive(current) && !current.keyMissed) {
      applied(botId, 'owner', { action: 'key-missed' })
    }
    throw new InvalidArgumentError(
      "Orca doesn't have this setup's key, so client isn't done. Your owner's card shows: Make a new key · Import a key file."
    )
  }
}

/** A write applies only to the run its checks read; the owner may start, stop, stamp, or replace it during them. */
export function requireUnchangedRun(
  botId: string,
  checked: GoogleSetupRun | null,
  allowNewRun = false
): void {
  const current = googleSetupRuns().get(botId)
  if (!checked) {
    if (!allowNewRun && current) {
      throw new InvalidArgumentError(
        'This Google setup changed while Orca checked it. Run `orca bot google-setup show` and carry on from there.'
      )
    }
    return
  }
  const homeChanged =
    (checked.home === undefined) !== (current?.home === undefined) ||
    Boolean(checked.home && current?.home && !sameBotHome(checked.home, current.home))
  if (
    current?.id !== checked.id ||
    (checked.state === 'running' && current.state !== 'running') ||
    homeChanged
  ) {
    throw new InvalidArgumentError(
      'This Google setup changed while Orca checked it. Run `orca bot google-setup show` and carry on from there.'
    )
  }
}

/** A bot's `done` stands only once Google answers for every chosen service. */
async function refuseUnfinishedDone(
  runtime: OrcaRuntimeService,
  run: GoogleSetupRun | null
): Promise<void> {
  if (run?.state !== 'running') {
    return
  }
  const connect = await resolveGoogleConnect()
  if (!connect) {
    throw new InvalidArgumentError("Google isn't available on this computer.")
  }
  // A fresh read, so a box ticked on a second sign-in counts; the saved one when Google can't be reached.
  const [accounts, clientKey] = await Promise.all([
    connect.checkAccounts().catch(() => connect.accounts()),
    connect.checkClient()
  ])
  const google = { client: await connect.client(), accounts, ...(clientKey ? { clientKey } : {}) }
  const access = savedBotGoogleAccess(runtime, run.botId)
  const marked = markGoogleSetupFinishedOutside(run, google, access)
  const refusal = googleSetupDoneRefusal(marked, google, access)
  if (refusal) {
    throw new InvalidArgumentError(`${refusal} Run done again once it's sorted.`)
  }
}

export async function savedGoogleSetup<T>(result: T, botId: string): Promise<T> {
  // Await the bot's decision. An independent card retry cannot undo a saved choice.
  await googleSetupRuns().load(botId)
  return result
}

/** Runs pre-write refusals, page-workspace ownership check, and run-unchanged verification. */
export async function checkGoogleSetupWrite(
  context: RpcContext,
  botId: string,
  actor: GoogleSetupActor,
  params: { change: z.infer<typeof GoogleSetupWrite>['change']; callerSessionId?: string }
): Promise<GoogleSetupChange> {
  const checked = googleSetupRuns().get(botId)
  let startHome: ReturnType<typeof callerSetupHome> | undefined
  if (params.change.action === 'start') {
    startHome = callerSetupHome(context, botId, params.callerSessionId)
    if (!startHome) {
      throw new InvalidArgumentError(OUTSIDE_AGENT_CHAT)
    }
    const running = googleSetupRuns().get(botId)
    if (running?.state === 'running' && running.home && !sameBotHome(running.home, startHome)) {
      throw new InvalidArgumentError(SETUP_HOME_NOT_YOURS)
    }
  } else {
    await requireSetupCaller(context, 'google', botId)
  }
  // After the Home check: these can change the run and its card.
  if (actor === 'bot') {
    await ownerCardOnRefusal(context.runtime, botId, async () => {
      if (params.change.action === 'done') {
        await refuseUnfinishedDone(context.runtime, checked)
      }
      await refuseClientDoneWithoutKey(botId, checked, params.change)
    })
  }
  const hasPage = 'browserPageId' in params.change && Boolean(params.change.browserPageId)
  await requireSetupPageInAgentWorkspace(context.runtime, botId, params.change, {
    signal: context.signal,
    setupHome: params.change.action === 'start' ? startHome : (checked?.home ?? null)
  })
  if (actor === 'bot' || hasPage) {
    requireUnchangedRun(botId, checked, params.change.action === 'start')
  }
  return startedIn(context, botId, params, startHome)
}

/** A start, stamped with the caller's Home (an agent's, the chat it ran from: from outside its chats
 *  it's refused, as its cards would have no Home). A person's other change only on a run in theirs. */
async function startedIn(
  context: RpcContext,
  botId: string,
  params: { change: GoogleSetupChange; callerSessionId?: string },
  precomputedHome?: ReturnType<typeof callerSetupHome>
): Promise<GoogleSetupChange> {
  const { change } = params
  if (change.action !== 'start') {
    await requireSetupCaller(context, 'google', botId)
    return change
  }
  const home =
    precomputedHome !== undefined
      ? precomputedHome
      : callerSetupHome(context, botId, params.callerSessionId)
  if (!home) {
    throw new InvalidArgumentError(OUTSIDE_AGENT_CHAT)
  }
  joinRunningGoogleSetup(botId, home)
  return { ...change, home }
}

export function requireCurrentAnswer(
  run: GoogleSetupRun | null,
  runId: string,
  card: GoogleSetupCard,
  values: string[],
  copy?: number
): void {
  const latest = run && googleSetupAnswerCopy(run, card, values)
  if (copy === undefined && latest && card === 'step' && values[0] === 'take-over') {
    throw new InvalidArgumentError('Update Orca to hand this replacement step back to the bot.')
  }
  if (
    copy === undefined &&
    latest &&
    (card === 'account' || card === 'services' || (card === 'path' && values[0] !== 'import')) &&
    run?.answers[card]
  ) {
    throw new InvalidArgumentError('Update Orca to answer this replacement setup card again.')
  }
  const connected = card === 'step' && values[0] === 'done' && values[1] === 'connect'
  if (
    runId !== run?.id ||
    (copy !== undefined && copy !== latest) ||
    (connected && run && googleSetupAwaitsKey(run))
  ) {
    throw new InvalidArgumentError('This Google setup card changed. Use the latest card in Home.')
  }
}

export async function requireGoogleSetupRun(
  context: RpcContext,
  botId: string,
  runId?: string
): Promise<string> {
  await googleSetupRuns().load(botId)
  const run = googleSetupRuns().get(botId)
  await requireSetupCaller(context, 'google', botId)
  if (!run || (runId && run.id !== runId) || googleSetupRuns().get(botId)?.id !== run.id) {
    throw new InvalidArgumentError('This Google setup card changed. Use the latest card in Home.')
  }
  if (!runId && run.restarted) {
    throw new InvalidArgumentError('Update Orca to answer cards after restarting Google setup.')
  }
  return run.id
}
