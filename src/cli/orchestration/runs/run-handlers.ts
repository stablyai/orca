import { abbreviateOrchestrationText } from '../../../shared/orchestration/orchestration-task-summary'
import { ORCHESTRATION_COORDINATOR_QUOTA_FAILOVER_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../../shared/orchestration/orchestration-run-pagination'
import type { RunRemovedWork } from '../../../shared/orchestration/orchestration-removed-work'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { formatRemovedWorkListing, formatRunRemovedWorkLine } from './removed-work-format'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import { withReceiptNext } from '../receipt-next-text'
import {
  findRunOlderRuntimeWillUnbind,
  olderRuntimeUnboundRunNext
} from '../recovery/older-runtime-run-binding'

const RUN_LIST_DEFAULT_LIMIT = 10

export const ORCHESTRATION_RUN_HANDLERS: Record<string, CommandHandler> = {
  'orchestration run-create': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const unboundRunId = await findRunOlderRuntimeWillUnbind(client, from).catch(() => null)
    const result = await callOrchestrationMutation<{
      run: { id: string; objective: string; consumer_generation: number }
      next?: string
    }>(client, flags, 'orchestration.runCreate', {
      objective: getRequiredStringFlag(flags, 'objective'),
      from
    })
    if (unboundRunId && unboundRunId !== result.result.run.id) {
      result.result.next = olderRuntimeUnboundRunNext(unboundRunId)
    }
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({ ...runFields(r.run), next: r.next })
      })
      return
    }
    printResult(result, json, (r) =>
      withReceiptNext(`Run ${r.run.id} created and bound: ${r.run.objective}`, r)
    )
  },

  'orchestration run-use': async ({ flags, client, cwd, json }) => {
    if (flags.has('quota-standby')) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (
        !status.result.capabilities?.includes(
          ORCHESTRATION_COORDINATOR_QUOTA_FAILOVER_RUNTIME_CAPABILITY
        )
      ) {
        throw new Error(
          'This runtime does not support coordinator quota failover; no Run binding was changed.'
        )
      }
    }
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await callOrchestrationMutation<{
      run: { id: string; objective: string; consumer_generation: number }
      quotaStandby?: string
    }>(client, flags, 'orchestration.runUse', {
      id: getRequiredStringFlag(flags, 'id'),
      from,
      ...(flags.has('quota-standby')
        ? { quotaStandby: getRequiredStringFlag(flags, 'quota-standby') }
        : {}),
      ...(flags.has('takeover-legacy') ? { takeoverLegacy: true } : {})
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({
          ...runFields(r.run),
          ...(r.quotaStandby ? { quota_standby: r.quotaStandby } : {})
        })
      })
      return
    }
    printResult(result, json, (r) =>
      r.quotaStandby
        ? `Run ${r.run.id} quota standby: ${r.quotaStandby}`
        : `Using Run ${r.run.id}: ${r.run.objective}`
    )
  },

  'orchestration run-current': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<{
      run: { id: string; objective: string } | null
      next?: string
    }>('orchestration.runCurrent', { from })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => (r.run ? { ...runFields(r.run), next: r.next } : { runId: null })
      })
      return
    }
    printResult(result, json, (r) =>
      r.run
        ? withReceiptNext(`${r.run.id} ${r.run.objective}`, r)
        : `No Run is bound to this ${from === undefined ? 'session' : 'terminal'}.`
    )
  },

  'orchestration run-list': async ({ flags, client, json }) => {
    const result = await client.call<{
      runs: { id: string; objective: string; legacy: number }[]
      nextCursor: string | null
    }>('orchestration.runList', {
      // A 100-Run first page costs an agent thousands of tokens; --full keeps today's page.
      limit:
        getOptionalPositiveIntegerFlag(flags, 'limit') ??
        (flags.has('full') ? ORCHESTRATION_RUN_PAGE_LIMIT : RUN_LIST_DEFAULT_LIMIT),
      cursor: getOptionalStringFlag(flags, 'cursor')
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({
          runs: r.runs.map((run) => {
            const { runId, ...rest } = runFields(run)
            // Objectives are caller-written and unbounded; --full prints them whole.
            return { id: runId, ...rest, objective: abbreviateOrchestrationText(run.objective) }
          }),
          nextCursor: r.nextCursor ?? undefined
        })
      })
      return
    }
    printResult(result, json, (r) => {
      const rows =
        r.runs.length === 0
          ? 'No Runs found.'
          : r.runs
              .map(
                (run) => `${run.id}${run.legacy ? ' [legacy, inspect only]' : ''} ${run.objective}`
              )
              .join('\n')
      return r.nextCursor ? `${rows}\nMore Runs: --cursor ${r.nextCursor}` : rows
    })
  },

  'orchestration run-show': async ({ flags, client, json }) => {
    const cursor = getOptionalStringFlag(flags, 'cursor')
    const removed = flags.has('removed') || cursor !== undefined
    const result = await client.call<{
      run: {
        id: string
        objective: string
        consumer_generation: number
        legacy: number
        created_at: string
      }
      removedWork?: RunRemovedWork
    }>('orchestration.runShow', {
      id: getRequiredStringFlag(flags, 'id'),
      ...(removed ? { removed: true } : {}),
      ...(cursor ? { cursor } : {})
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({ ...runFields(r.run), removedWork: r.removedWork }),
        text: (_, r) =>
          removed
            ? formatRemovedWorkListing(r.run.id, r.removedWork, cursor)
            : `${r.run.id}${r.run.legacy ? ' [legacy, inspect only]' : ''} ${r.run.objective}${formatRunRemovedWorkLine(r.run.id, r.removedWork)}`
      })
      return
    }
    printResult(result, json, (r) =>
      removed
        ? formatRemovedWorkListing(r.run.id, r.removedWork, cursor)
        : `${r.run.id}${r.run.legacy ? ' [legacy, inspect only]' : ''} ${r.run.objective}\n` +
          `consumer generation ${r.run.consumer_generation}; created ${r.run.created_at}` +
          `${formatRunRemovedWorkLine(r.run.id, r.removedWork)}`
    )
  }
}

function runFields(run: { id: string; objective: string; legacy?: number }) {
  return { runId: run.id, objective: run.objective, legacy: run.legacy ? true : undefined }
}
