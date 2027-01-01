// Workers of a bot that is never its person, on another computer: Orca's sign-in for the bot is only on
// the bot's own, so the order says "without GitHub", and that computer keeps its gh away from them.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext } from '../../runtime/rpc/core'
import {
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_WITHOUT_GITHUB_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import { serverSupportsNow } from '../../runtime/orchestration/federation/remote-owned/remote-owned-server-capability'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { resolveDispatchCreator } from '../../runtime/rpc/methods/orchestration/runs/dispatch-creator'
import { dispatchWithoutGitHub } from '../../runtime/orchestration/workers/launch/worker-without-github-mark'
import { botOfSession } from '../chats/bot-session-tabs'
import { botGitHubOf } from './bot-github-runtime'
import { gitHubIsHandledOutside } from './bot-github-sign-in'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { workerOf } from './bot-of-worker-chat'

type Caller = Pick<RpcContext, 'orchestrationCaller'>

/** What a start on `server` says about GitHub. Refused where that Orca is too old to keep to it: the
 *  worker would work there under another name, and nobody would notice. */
export async function gitHubOfRemoteStart(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  from: string | undefined,
  caller: Caller,
  earlier: { retryOf?: string; task?: string } = {}
): Promise<{ withoutGitHub?: true }> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const lastRun = earlier.task ? db.dispatches.getDispatchContext(earlier.task) : undefined
  // Another try keeps it, whoever asks for it.
  const isKept = [earlier.retryOf, lastRun?.id].some((id) => dispatchWithoutGitHub(db, id))
  if (!isKept && !(await startsWithoutGitHub(runtime, from, caller))) {
    return {}
  }
  if (
    !(await serverSupportsNow(runtime, server, [
      ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_WITHOUT_GITHUB_RUNTIME_CAPABILITY
    ]))
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Update Orca on ${server.name} first: its version would let this bot's worker use the GitHub sign-in of that computer. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return { withoutGitHub: true }
}

/** Whether a worker on this computer may not use its GitHub sign-in, by who starts it. */
export const startsAwayFromComputersGitHub = async (
  ...start: Parameters<typeof startsWithoutGitHub>
): Promise<boolean> => !gitHubIsHandledOutside() && (await startsWithoutGitHub(...start))

/** As above for one whose task exists already. */
export async function worksAwayFromComputersGitHub(
  { bots }: OrcaRuntimeService['parts'],
  db: OrchestrationDb,
  dispatchId: string
): Promise<boolean> {
  if (dispatchWithoutGitHub(db, dispatchId)) {
    return true
  }
  const gitHub = botGitHubOf(bots)
  if (gitHubIsHandledOutside() || !(await gitHub.mayChangeChats())) {
    return false
  }
  const bot = workerOf(bots, db, db.dispatches.getDispatchContextById(dispatchId))?.bot
  return bot !== undefined && (await gitHub.isNeverItsPerson(bot))
}

async function startsWithoutGitHub(
  runtime: OrcaRuntimeService,
  from: string | undefined,
  { orchestrationCaller }: Caller
): Promise<boolean> {
  const { bots, orchestration } = runtime.parts
  const db = orchestration.getOrchestrationDb()
  // The start's own caller, so that a worker in a terminal or on another host is found as it is there.
  const creator = resolveDispatchCreator(runtime, from, orchestrationCaller)
  const dispatch = db.dispatchDepth.liveDispatchOf(creator)
  // A worker that was itself ordered without it passes that on.
  if (dispatchWithoutGitHub(db, dispatch?.id)) {
    return true
  }
  const gitHub = botGitHubOf(bots)
  if (!(await gitHub.mayChangeChats())) {
    return false
  }
  const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
  const bot =
    (sessionId && botOfSession(bots.records, sessionId)) ||
    workerOf(bots, db, dispatch)?.bot ||
    null
  return bot !== null && (await gitHub.isNeverItsPerson(bot))
}
