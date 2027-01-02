import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { OrchestrationError } from '../orchestration-error'
import { getWorkerAttachment } from '../db/worker-dispatch/worker-attachment-store'
import {
  DEFAULT_WORKER_TRANSFER_MAX_BYTES,
  INBOX_DIR,
  parseWorkerTransferTarget,
  SHARED_REF_PREFIX,
  transferLabel
} from '#shared/orchestration/transfer/worker-transfer-contract'
import {
  callerDispatch,
  dispatchEndpoint,
  hostEndpoint,
  refuseOtherRunCaller,
  type TransferEndpoint
} from './worker-transfer-endpoints'
import { relayTransfer, type TransferResult } from './worker-transfer-relay'

type Caller = Pick<RpcContext, 'orchestrationCaller'>

function invalid(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

type Target = {
  endpoint: TransferEndpoint
  toDispatchId: string | null
  targetKey: string
}

/** `dispatch:<id>` (a worker of the same Run) or `host:<name>`; refused across Runs. */
async function resolveTarget(
  runtime: OrcaRuntimeService,
  to: string,
  fromDispatchId: string,
  runId: string
): Promise<Target> {
  const parsed = parseWorkerTransferTarget(to)
  if (!parsed) {
    throw invalid(`--to ${to}: name dispatch:<id> or host:<name>.`)
  }
  if (parsed.kind === 'host') {
    const endpoint = await hostEndpoint(runtime, parsed.host, runId)
    return { endpoint, toDispatchId: null, targetKey: `host:${endpoint.environmentId}` }
  }
  if (parsed.dispatchId === fromDispatchId) {
    throw invalid('A worker cannot share with itself.')
  }
  const target = dispatchEndpoint(runtime, parsed.dispatchId)
  if (target.runId !== runId) {
    throw new OrchestrationError(
      'forbidden',
      `${parsed.dispatchId} works in another Run; transfers stay between workers of one Run. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return {
    endpoint: target.endpoint,
    toDispatchId: parsed.dispatchId,
    targetKey: `dispatch:${parsed.dispatchId}`
  }
}

/** Without --to, an attached agent's work goes back to the worker it is attached to. */
function defaultTarget(runtime: OrcaRuntimeService, dispatchId: string): string {
  const parent = getWorkerAttachment(
    runtime.parts.orchestration.getOrchestrationDb(),
    dispatchId
  )?.parentDispatchId
  if (!parent) {
    throw invalid('Name the target with --to dispatch:<id> or --to host:<name>.')
  }
  return `dispatch:${parent}`
}

export type ShareInput = {
  dispatch: string
  to?: string
  includeUncommitted?: boolean
  review?: boolean
  maxBytes?: number
  from?: string
}

export async function shareWorkerCommits(
  runtime: OrcaRuntimeService,
  input: ShareInput,
  ctx: Caller
): Promise<TransferResult> {
  const source = dispatchEndpoint(runtime, input.dispatch)
  refuseOtherRunCaller(runtime, ctx, input.from, source.runId)
  const target = await resolveTarget(
    runtime,
    input.to ?? defaultTarget(runtime, input.dispatch),
    input.dispatch,
    source.runId
  )
  const label = transferLabel(input.dispatch)
  return relayTransfer(runtime, {
    kind: 'commits',
    fromDispatchId: input.dispatch,
    source: source.endpoint,
    target: target.endpoint,
    toDispatchId: target.toDispatchId,
    targetKey: target.targetKey,
    includeUncommitted: input.includeUncommitted === true,
    paths: [],
    // A host target has no worker to fetch for: the commits are only useful checked out.
    review: input.review ?? target.toDispatchId === null,
    reviewName: `Review of ${input.dispatch}`,
    maxBytes: input.maxBytes ?? DEFAULT_WORKER_TRANSFER_MAX_BYTES,
    mail: ({ seq, pack }) => {
      const ref = `${SHARED_REF_PREFIX}/${label}/${seq}`
      const n = pack.commitCount
      const snapshot = input.includeUncommitted
        ? '\nThe newest commit is a snapshot of uncommitted work (Orca made it; it is on no branch).'
        : ''
      return {
        subject: `${n} commit${n === 1 ? '' : 's'} from ${input.dispatch} at ${ref}`,
        body: `${input.dispatch} on ${source.endpoint.name} shared ${n} commit${n === 1 ? '' : 's'} into this repository, at ${ref} (tip ${pack.tip ?? '?'}).${snapshot}\nLook: git log --oneline HEAD..${ref}\nTake: git cherry-pick HEAD..${ref}   or   git merge ${ref}`
      }
    }
  })
}

export type SendFilesInput = {
  to: string
  dispatch?: string
  paths: string[]
  maxBytes?: number
  from?: string
}

export async function sendWorkerFiles(
  runtime: OrcaRuntimeService,
  input: SendFilesInput,
  ctx: Caller
): Promise<TransferResult> {
  const fromDispatch = input.dispatch ?? callerDispatch(runtime, ctx, input.from)?.dispatchId
  if (!fromDispatch) {
    throw invalid('Name the worker whose worktree holds the files with --dispatch <id>.')
  }
  const source = dispatchEndpoint(runtime, fromDispatch)
  refuseOtherRunCaller(runtime, ctx, input.from, source.runId)
  const target = await resolveTarget(runtime, input.to, fromDispatch, source.runId)
  const label = transferLabel(fromDispatch)
  return relayTransfer(runtime, {
    kind: 'files',
    fromDispatchId: fromDispatch,
    source: source.endpoint,
    target: target.endpoint,
    toDispatchId: target.toDispatchId,
    targetKey: target.targetKey,
    includeUncommitted: false,
    paths: input.paths,
    review: false,
    maxBytes: input.maxBytes ?? DEFAULT_WORKER_TRANSFER_MAX_BYTES,
    mail: ({ seq, pack }) => {
      const dir = `${INBOX_DIR}/${label}/${seq}/`
      const shown = pack.files.slice(0, 50).map((file) => `  ${file}`)
      const more =
        pack.files.length > shown.length ? [`  … and ${pack.files.length - shown.length} more`] : []
      const n = pack.files.length
      return {
        subject: `${n} file${n === 1 ? '' : 's'} from ${fromDispatch} in ${dir}`,
        body: [
          `${fromDispatch} on ${source.endpoint.name} sent ${n} file${n === 1 ? '' : 's'} to ${dir} in this worktree (kept out of git):`,
          ...shown,
          ...more
        ].join('\n')
      }
    }
  })
}
