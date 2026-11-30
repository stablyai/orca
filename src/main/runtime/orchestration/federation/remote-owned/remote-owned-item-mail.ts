import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcRequest } from '../../../rpc/core'
import { isDispatchMutationMessageType } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { OrchestrationError } from '../../orchestration-error'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../../db/remote-owned/remote-dispatch-records'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { remoteServerName } from './remote-owned-reads'

type ItemMailSubject = { link: RemoteRunLinkRow; dispatchId?: string; questionId?: string }

/**
 * A send with `--item` about a worker or question a paired server owns never goes there: item
 * numbers are this computer's, so the server's store would miss the item or write to its own item
 * of that number. Refused before any forward, whichever field named the server's worker, and
 * without asking the server anything: every CLI send carries a request id, so a key proves no
 * retry, and a receipt the server lacks proves nothing. The refusal speaks only for this attempt.
 */
export async function refuseRemoteItemMail(
  runtime: OrcaRuntimeService,
  request: Pick<RpcRequest, 'method' | 'orchestrationRequestId'>,
  subject: ItemMailSubject,
  values: Record<string, unknown>
): Promise<void> {
  const raw = values.item
  // Every CLI send carries a request id, so it proves no retry.
  const requestId = request.orchestrationRequestId
  if (request.method !== 'orchestration.send' || typeof raw !== 'string') {
    return
  }
  const { link } = subject
  const server = await remoteServerName(runtime, link.environment_id, link.server_name)
  // An earlier attempt under the same request id, if this is a retry, keeps whatever it did there;
  // a receipt there is evidence of it, and none is not proof it did nothing.
  const earlier = requestId
    ? ` If this repeats an earlier attempt, that attempt is unchanged: \`orchestration request-show --request ${requestId} --on ${server}\` may find its receipt there, but finding none doesn't prove it had no effect.`
    : ''
  throw new OrchestrationError(
    'invalid_argument',
    `${refusal(runtime, subject, values, raw, server)}${earlier}`,
    { effectsApplied: false, server, ...(requestId ? { requestId } : {}) }
  )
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
  // worker-start --item's own terms: a bot's own chat on this computer, on an item it admits.
  const start = `independent new work can start with \`orchestration worker-start --item ${item || '<n>'}\` from a bot's own chat on this computer (not a worker or background run), if the item exists here, is open and has room for another link`
  const { dispatchId, questionId } = subject
  const type = typeof values.type === 'string' ? values.type : undefined
  const refused = `This send was refused before reaching ${server}, so it changed nothing.`
  if (!dispatchId || values.to !== `dispatch:${dispatchId}`) {
    const about = questionId ? `question ${questionId}` : `Dispatch ${dispatchId}`
    const answer = questionId
      ? ` To answer the question, use \`orchestration reply --id ${questionId}\`.`
      : ''
    return `--item names a chat on this computer, and this send also names ${about}, which is ${server}'s, so it can't carry ${named}. ${refused}${answer} There is no way to send ${named}'s mail about it.`
  }
  if (isDispatchMutationMessageType(type)) {
    return `A ${type} for Dispatch ${dispatchId} is its own worker's to send, on ${server}, and never carries --item. ${refused}`
  }
  // No item-bound continuation of the server's worker exists: only independent work starts here.
  const fresh = `There is no way to continue Dispatch ${dispatchId}'s work for ${named}; ${start}. That worker starts without ${dispatchId}'s context or worktree.`
  if (subject.link.state !== 'open') {
    return `This Run's link to ${server} is no longer open (re-paired or reset), so nothing more goes to Dispatch ${dispatchId} and its state there is no longer known here. ${refused} ${fresh}`
  }
  const record = getRemoteDispatch(runtime.getOrchestrationDb(), dispatchId)
  if (record && !isRemoteDispatchTerminal(record)) {
    return `Dispatch ${dispatchId} is still working on ${server}, and a working worker takes no work for an item. ${refused} Wait for its report. ${fresh}`
  }
  return `Dispatch ${dispatchId} ran on ${server}, where ${named} doesn't exist: item numbers are this computer's. ${refused} ${fresh}`
}
