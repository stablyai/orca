import type { CommandHandler } from '../../dispatch/dispatch'
import { printOrchestrationReceipt } from '../agent-view'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { injectedSessionAddress } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type DispatchSummary = { id: string; task_id: string; status: string }

function withDispatchSummaryFields<T extends { dispatch: DispatchSummary | null }>(
  result: T
): T & { dispatchId?: string; taskId?: string; status?: string } {
  if (!result.dispatch) {
    return result
  }
  return {
    dispatchId: result.dispatch.id,
    taskId: result.dispatch.task_id,
    status: result.dispatch.status,
    ...result
  }
}

export const ORCHESTRATION_DISPATCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration dispatch': async ({ flags, client, cwd, json }) => {
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const dryRun = flags.has('dry-run') ? true : undefined
    const returnPreamble = flags.has('return-preamble') ? true : undefined
    const toFlag = dryRun ? getOptionalStringFlag(flags, 'to') : getRequiredStringFlag(flags, 'to')
    const to = toFlag ? await resolveRecipientReference(client, toFlag) : toFlag
    const result = await callOrchestrationMutation<{
      dispatch: DispatchSummary | null
      injected?: boolean
      dryRun?: boolean
      preamble?: string
    }>(client, flags, 'orchestration.dispatch', {
      task: getRequiredStringFlag(flags, 'task'),
      run: getOptionalStringFlag(flags, 'run'),
      to,
      from,
      inject: flags.has('inject') ? true : undefined,
      dryRun,
      returnPreamble,
      devMode: isDevCliInvocation()
    })
    printOrchestrationReceipt(
      { ...result, result: withDispatchSummaryFields(result.result) },
      { flags, json },
      (value) => {
        if (value.dryRun) {
          return value.preamble ?? ''
        }
        const base = `Dispatched ${value.dispatch?.task_id} -> ${value.dispatch?.id} [${value.dispatch?.status}]`
        return value.preamble ? `${base}\n\n--- Preamble ---\n${value.preamble}` : base
      }
    )
  }
}

export const ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS: Record<string, CommandHandler> = {
  'orchestration dispatch-show': async ({ flags, client, cwd, json }) => {
    const showPreamble = flags.has('preamble') ? true : undefined
    // --from fills preview text rather than asserting caller identity, so it is intentionally unfenced.
    const from = showPreamble
      ? (getOptionalStringFlag(flags, 'from') ??
        injectedSessionAddress() ??
        (await resolveCoordinatorTerminalHandle(flags, cwd, client)))
      : undefined
    const result = await client.call<{
      dispatch: DispatchSummary | null
      preamble?: string
    }>('orchestration.dispatchShow', {
      task: getRequiredStringFlag(flags, 'task'),
      preamble: showPreamble,
      from,
      devMode: isDevCliInvocation()
    })
    printOrchestrationReceipt(
      { ...result, result: withDispatchSummaryFields(result.result) },
      { flags, json },
      (value) => {
        if (value.preamble && showPreamble) {
          return value.preamble
        }
        if (!value.dispatch) {
          return 'No dispatch context found.'
        }
        return `${value.dispatch.id} task=${value.dispatch.task_id} [${value.dispatch.status}]`
      }
    )
  },

  'orchestration brief': async ({ flags, client, json }) => {
    const result = await client.call<{
      dispatchId: string
      taskId: string
      fetchedAt: string | null
      preamble: string
    }>('orchestration.brief', {
      dispatch: getRequiredStringFlag(flags, 'dispatch'),
      devMode: isDevCliInvocation()
    })
    printOrchestrationReceipt(result, { flags, json }, (value) => value.preamble)
  }
}
