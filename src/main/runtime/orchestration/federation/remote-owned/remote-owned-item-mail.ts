import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isDispatchMutationMessageType } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { RETRY_NOT_REPLAYABLE_CODE } from '../../../../../shared/orchestration/orchestration-retry-request-id'
import { OrchestrationError } from '../../orchestration-error'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../../db/remote-owned/remote-dispatch-records'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import type { RemoteForwardKey } from './remote-forward-caller'
import { remoteServerName } from './remote-owned-reads'

// A sleeping server's socket stays open, so the receipt lookup gives up soon.
const RECEIPT_LOOKUP_TIMEOUT_MS = 5_000

type ItemMailSubject = { link: RemoteRunLinkRow; dispatchId?: string; questionId?: string }

/**
 * A send with `--item` about a worker or question a paired server owns never goes there: item
 * numbers are this computer's, so the server's store would miss the item or write to its own item
 * of that number. Refused before any forward, whichever field named the server's worker. A keyed
 * retry first asks the server for its receipt, since an earlier attempt may have gone there.
 */
export async function refuseRemoteItemMail(
  runtime: OrcaRuntimeService,
  method: string,
  subject: ItemMailSubject,
  values: Record<string, unknown>,
  forward: RemoteForwardKey | undefined
): Promise<void> {
  const raw = values.item
  if (method !== 'orchestration.send' || typeof raw !== 'string') {
    return
  }
  const { link } = subject
  const server = await remoteServerName(runtime, link.environment_id, link.server_name)
  if (forward) {
    const earlier = await serverReceipt(runtime, link, forward.key)
    if (earlier === 'present') {
      // The server holds this request's outcome: the forward replays it there and runs nothing new.
      return
    }
    if (earlier === 'unknown') {
      // Not run again, as for any retry that can't replay; the earlier attempt's outcome is unknown.
      throw new OrchestrationError(
        RETRY_NOT_REPLAYABLE_CODE,
        `--item can't go to ${server}, and ${server} didn't answer whether an earlier attempt of request ${forward.requestId} reached it, so that attempt may have taken effect there. Check it with \`orchestration request-show --request ${forward.requestId} --on ${server}\`.`,
        { requestId: forward.requestId, server }
      )
    }
  }
  throw new OrchestrationError('invalid_argument', refusal(runtime, subject, values, raw, server), {
    effectsApplied: false,
    server
  })
}

async function serverReceipt(
  runtime: OrcaRuntimeService,
  link: RemoteRunLinkRow,
  key: string
): Promise<'present' | 'absent' | 'unknown'> {
  try {
    // The server keys a forwarded request by this caller's scoped key, as `request-show --on` reads it.
    const answer: unknown = await runtime.callOrchestrationWorkerServer(
      link.environment_id,
      'orchestration.requestShow',
      { request: key },
      RECEIPT_LOOKUP_TIMEOUT_MS,
      undefined,
      { expectedEnvironmentPairingRevision: link.pairing_revision ?? undefined }
    )
    const state =
      answer && typeof answer === 'object' && 'state' in answer ? answer.state : undefined
    return state === 'absent' ? 'absent' : typeof state === 'string' ? 'present' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** What each intent can do instead; none drops the item, which would change what the mail is for. */
function refusal(
  runtime: OrcaRuntimeService,
  subject: ItemMailSubject,
  values: Record<string, unknown>,
  raw: string,
  server: string
): string {
  const item = raw.trim()
  const named = item ? `item ${item}` : 'a blank --item'
  const start = `\`orchestration worker-start --item ${item || '<n>'}\``
  const { dispatchId, questionId } = subject
  const type = typeof values.type === 'string' ? values.type : undefined
  if (!dispatchId || values.to !== `dispatch:${dispatchId}`) {
    const about = questionId ? `question ${questionId}` : `Dispatch ${dispatchId}`
    const answer = questionId
      ? ` To answer the question, use \`orchestration reply --id ${questionId}\`.`
      : ''
    return `--item names a chat on this computer, and this send also names ${about}, which is ${server}'s, so it can't carry ${named}. Nothing was sent.${answer} There is no way to send ${named}'s mail about it.`
  }
  if (isDispatchMutationMessageType(type)) {
    return `A ${type} for Dispatch ${dispatchId} is its own worker's to send, on ${server}, and never carries --item. Nothing was sent.`
  }
  const record = getRemoteDispatch(runtime.getOrchestrationDb(), dispatchId)
  if (record && !isRemoteDispatchTerminal(record)) {
    return `Dispatch ${dispatchId} is still working on ${server}, and a working worker takes no work for an item. Nothing was sent. Wait for its report; new work for ${named} starts on this computer with ${start}.`
  }
  return `Dispatch ${dispatchId} ran on ${server}, where ${named} doesn't exist: item numbers are this computer's. Nothing was sent. New work for it starts on this computer with ${start}, as a fresh worker without ${dispatchId}'s context or worktree.`
}
