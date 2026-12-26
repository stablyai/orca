import { abbreviateOrchestrationText } from '../../../shared/orchestration/orchestration-task-summary'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import { getPresentStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeRequestSelection } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isRecord } from '../../../shared/validation/record'
import { ORCHESTRATION_RUN_USE_GENERATION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../../shared/orchestration/orchestration-run-pagination'
import type { RunRemovedWork } from '../../../shared/orchestration/orchestration-removed-work'
import type { DisplacedCoordinator } from '../../../shared/orchestration/displaced-coordinator'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { formatRemovedWorkListing, formatRunRemovedWorkLine } from './removed-work-format'
import { followUpServerFlag } from '../../hosts/remote-server-selection'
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
    const generation = getPresentStringFlag(flags, 'expect-generation')
    if (
      generation !== undefined &&
      (!/^\d+$/.test(generation) || !Number.isSafeInteger(Number(generation)))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--expect-generation requires a non-negative safe integer.'
      )
    }
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const params = {
      id: getRequiredStringFlag(flags, 'id'),
      from,
      ...(generation !== undefined ? { expectedConsumerGeneration: Number(generation) } : {}),
      ...(flags.has('takeover-legacy') ? { takeoverLegacy: true } : {})
    }
    const result = await callOrchestrationMutation<{
      run: { id: string; objective: string; consumer_generation: number }
      previousCoordinator?: DisplacedCoordinator
    }>(
      client,
      flags,
      'orchestration.runUse',
      params,
      generation === undefined ? undefined : { requestSelection: conditionalRunUse(params) }
    )
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({
          ...runFields(r.run),
          previousCoordinator: r.previousCoordinator,
          warning: r.previousCoordinator && displacedCoordinatorWarning(r.previousCoordinator)
        })
      })
      return
    }
    printResult(result, json, (r) =>
      [
        `Using Run ${r.run.id}: ${r.run.objective}`,
        ...(r.previousCoordinator ? [formatDisplacedCoordinator(r.previousCoordinator)] : [])
      ].join('\n')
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
        getOptionalPositiveIntegerValueFlag(flags, 'limit') ??
        (flags.has('full') ? ORCHESTRATION_RUN_PAGE_LIMIT : RUN_LIST_DEFAULT_LIMIT),
      cursor: getPresentStringFlag(flags, 'cursor')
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
    const cursor = getPresentStringFlag(flags, 'cursor')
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
    const serverFlag = followUpServerFlag(flags)
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (r) => ({ ...runFields(r.run), removedWork: r.removedWork }),
        text: (_, r) =>
          removed
            ? formatRemovedWorkListing(r.run.id, r.removedWork, cursor, serverFlag)
            : `${r.run.id}${r.run.legacy ? ' [legacy, inspect only]' : ''} ${r.run.objective}${formatRunRemovedWorkLine(r.run.id, r.removedWork, serverFlag)}`
      })
      return
    }
    printResult(result, json, (r) =>
      removed
        ? formatRemovedWorkListing(r.run.id, r.removedWork, cursor, serverFlag)
        : `${r.run.id}${r.run.legacy ? ' [legacy, inspect only]' : ''} ${r.run.objective}\n` +
          `consumer generation ${r.run.consumer_generation}; created ${r.run.created_at}` +
          `${formatRunRemovedWorkLine(r.run.id, r.removedWork, serverFlag)}`
    )
  }
}

// Older hosts silently drop the condition, so check the connection that will carry the bind.
function conditionalRunUse(params: unknown): RuntimeRequestSelection {
  return {
    separateSocketRefusal:
      "A paired machine's relay cannot verify --expect-generation. Run the command inside the WSL host.",
    paramsForStatus: (status) => {
      if (
        !isRecord(status) ||
        !Array.isArray(status.capabilities) ||
        !status.capabilities.includes(ORCHESTRATION_RUN_USE_GENERATION_RUNTIME_CAPABILITY)
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host cannot check --expect-generation. No binding was requested. Update Orca on that host.',
          { requestSent: false, effectsApplied: false }
        )
      }
      return params
    }
  }
}

function displacedCoordinatorWarning(previous: DisplacedCoordinator): string | undefined {
  return previous.liveness === 'live'
    ? `${previous.address} is still open and no longer coordinates this Run. If you were not handed this Run, ask the user which of you should coordinate it.`
    : undefined
}

function formatDisplacedCoordinator(previous: DisplacedCoordinator): string {
  const line = `Previous coordinator: ${previous.address} (${previous.liveness}, consumer generation ${previous.consumerGeneration})`
  const warning = displacedCoordinatorWarning(previous)
  return warning ? `${line}\nWarning: ${warning}` : line
}

function runFields(run: { id: string; objective: string; legacy?: number }) {
  return { runId: run.id, objective: run.objective, legacy: run.legacy ? true : undefined }
}
