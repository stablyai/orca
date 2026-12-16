import { botItemLinksOnePerChain, type BotItemLinkView } from '../../../../shared/bots/bot-items'
import { inlineUntrusted } from '../../../../shared/quoted-text-fence'
import { SETTLED_WORKER_STATES } from '../../../../shared/orchestration/fleet/orchestration-fleet-next-action'
import type {
  BotItemReassignNotice,
  BotItemReportDestination,
  BotItemWorkerNotice
} from '../../../../shared/bots/bot-item-reassign-notice'
import {
  runBoundToCoordinator,
  runCoordinatorKey,
  sessionCallerOf,
  type OrchestrationSessionCaller
} from '../../orchestration/addressing/orchestration-caller-identity'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../../orchestration/db/remote-owned/remote-dispatch-records'
import { activeCreatorDispatch } from '../../orchestration/workers/reports/dispatch-report-mailbox'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { BotItemReassignOutcome } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { RpcContext } from '../core'
import { botChatMailReachNow } from './bots-chat-reach'
import type { BotItemWriter } from './bots-items-caller'

const ROUTING =
  'Moving the item does not move linked workers. The destination chat may miss their reports or questions, and coordinator actions may return consumer_fenced.'
const UNKNOWN = 'A reporting destination could not be verified.'
const UNKNOWN_STATE =
  'Worker status is unconfirmed (unknown). If still running, its reporting route stays the same.'

type RunRoute = {
  destination: BotItemReportDestination
  targetChat: boolean
  callerCoordinates: boolean
}

type NoticeRuntime = Pick<OrcaRuntimeService, 'botItems' | 'getOrchestrationDb' | 'lookAround'>
type NoticeWriter = Pick<BotItemWriter, 'actor' | 'bot'>

export function reassignNoticeFields(
  context: RpcContext,
  writer: NoticeWriter | undefined,
  { movedTo }: Pick<BotItemReassignOutcome, 'movedTo'>,
  updated: Pick<BotItemRecord, 'ownerBotId' | 'chatId'>,
  links: readonly BotItemLinkView[]
): { reassignNotice?: BotItemReassignNotice } {
  const caller = sessionCallerOf(context.orchestrationCaller)
  if (!writer || !caller || !movedTo) {
    return {}
  }
  const atDestination = updated.ownerBotId === movedTo.botId && updated.chatId === movedTo.chatId
  const notice = botItemReassignNotice(
    context.runtime,
    writer,
    caller,
    links,
    atDestination ? movedTo.chatId : null
  )
  return notice ? { reassignNotice: notice } : {}
}

function botItemReassignNotice(
  runtime: NoticeRuntime,
  writer: NoticeWriter,
  caller: OrchestrationSessionCaller,
  links: readonly BotItemLinkView[],
  targetChat: string | null
): BotItemReassignNotice | undefined {
  const workers: BotItemWorkerNotice[] = []
  let unknownRoute = false
  let unknownState = false
  const routes = new Map<string, RunRoute | null>()

  function readRoute(runId: string): RunRoute | null {
    const db = runtime.getOrchestrationDb()
    const run = db.getRun(runId)
    if (!run) {
      return null
    }
    const key = runCoordinatorKey(run)
    const callerCoordinates = runBoundToCoordinator(run, caller)
    let destination: BotItemReportDestination = { kind: 'unknown' }
    let atTarget = false
    if (db.getPeerRun(runId)) {
      destination = { kind: 'peer' }
    } else if (key.orcaSessionId) {
      const chatId = runtime.botItems.chatRootOf(key.orcaSessionId)
      atTarget = chatId === targetChat
      if (chatId === writer.actor.chatId) {
        const title = runtime.botItems.chatTitleOf(chatId)
        destination = { kind: 'chat', chatId, ...(title ? { title: inlineUntrusted(title) } : {}) }
      } else if (!atTarget) {
        const reach = botChatMailReachNow(runtime, writer.bot, chatId)
        if (reach.kind === 'reachable') {
          destination = {
            kind: 'chat',
            chatId,
            ...(reach.title ? { title: inlineUntrusted(reach.title) } : {})
          }
        }
      }
    } else if (key.terminalHandle || key.paneKey) {
      const handle = key.terminalHandle
      destination = {
        kind: 'terminal',
        ...(handle && handle === caller.terminalHandle ? { handle } : {})
      }
    } else {
      destination = { kind: 'unbound' }
    }
    return { destination, targetChat: atTarget, callerCoordinates }
  }

  try {
    for (const link of botItemLinksOnePerChain(links)) {
      if (link.kind !== 'dispatch' || (link.state !== 'working' && link.state !== 'unknown')) {
        continue
      }
      const id = link.latest ?? link.ref
      const db = runtime.getOrchestrationDb()
      const local = db.getDispatchContextById(id)
      const remote = local ? undefined : getRemoteDispatch(db, id)
      // The linked attempt may have settled while the reassign note and owed mail were delivered.
      if (local) {
        if (local.status !== 'pending' && local.status !== 'dispatched') {
          continue
        }
        const worker = db.getWorkerDispatch(id)
        if (worker && SETTLED_WORKER_STATES.has(worker.state)) {
          continue
        }
      } else if (remote && isRemoteDispatchTerminal(remote)) {
        continue
      }
      if (!targetChat) {
        unknownRoute = true
        unknownState = true
        break
      }
      const dispatch = local ?? remote
      if (!dispatch) {
        unknownRoute = true
        unknownState ||= link.state === 'unknown'
        continue
      }
      const runId = dispatch.run_id
      let route = routes.get(runId)
      if (route === undefined) {
        route = readRoute(runId)
        routes.set(runId, route)
      }
      const parent = local && activeCreatorDispatch(db, local)
      if (!parent && route?.targetChat) {
        continue
      }
      const creator = dispatch.creator_orca_session_id
      const startedHere =
        creator &&
        (!remote || remote.asker_proven === 1) &&
        runtime.botItems.chatRootOf(creator) === writer.actor.chatId
      const visibleRun =
        route &&
        (route.callerCoordinates ||
          route.destination.kind === 'chat' ||
          (startedHere && (route.targetChat || route.destination.kind !== 'unknown')))
      if (!visibleRun && !startedHere) {
        unknownRoute = true
        unknownState ||= link.state === 'unknown'
        continue
      }
      let destination: BotItemReportDestination = route?.destination ?? { kind: 'unknown' }
      if (parent) {
        destination = {
          kind: 'parent',
          ...(route?.callerCoordinates ? { dispatchId: parent.id } : {})
        }
      }
      workers.push({
        dispatchId: id,
        state: link.state,
        ...(link.title ? { title: inlineUntrusted(link.title) } : {}),
        ...(visibleRun ? { runId } : {}),
        destination
      })
    }
  } catch {
    console.warn(
      '[bots] items: could not verify a linked worker reporting route after reassignment'
    )
    unknownRoute = true
    unknownState = true
  }
  if (!workers.length && !unknownRoute) {
    return undefined
  }
  const words = [ROUTING]
  if (unknownRoute) {
    words.push(UNKNOWN)
  }
  if (unknownState || workers.some((worker) => worker.state === 'unknown')) {
    words.push(UNKNOWN_STATE)
  }
  return { summary: words.join(' '), workers }
}
