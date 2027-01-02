import type { HandlerContext } from '../../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { getOptionalSizeMibFlag } from '../hosts/size-flags'
import { resolveCallerHeadBaseBranch } from '../../workspaces/caller-head-base-branch'

/** worker-start's params from its flags (one start; --spread starts several from them). */
export async function buildWorkerStartParams(
  ctx: Pick<HandlerContext, 'flags' | 'client' | 'cwd'>
): Promise<Record<string, unknown>> {
  const { flags, client, cwd } = ctx
  const terminalFlag = getPresentStringFlag(flags, 'terminal')
  const model = getPresentNonBlankStringFlag(flags, 'model')
  const effort = getPresentNonBlankStringFlag(flags, 'effort')
  if (model || effort) {
    const status = await client.call('status.get')
    if (
      !status.result.capabilities?.includes(
        ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
      )
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The connected Orca runtime does not support worker model or effort overrides. Update or restart Orca and try again.'
      )
    }
  }
  const task = getPresentNonBlankStringFlag(flags, 'task')
  const spec = await readTextOrFileFlag(flags, cwd, 'spec', false)
  const taskTitle = getOptionalStringFlag(flags, 'task-title')
  const deps = getPresentNonBlankStringFlag(flags, 'deps')
  // An empty --parent must fail: a dropped parent silently starts a root worker.
  const parent = getPresentStringFlag(flags, 'parent')
  // An empty --item/--for must fail: a dropped link silently starts an unlinked worker.
  const item = getPresentNonBlankStringFlag(flags, 'item')
  const forQuestion = getPresentNonBlankStringFlag(flags, 'for')
  const on = getPresentStringFlag(flags, 'on')
  const repo = getPresentStringFlag(flags, 'repo')
  const baseBranch = getPresentNonBlankStringFlag(flags, 'base-branch')
  // With --on the terminal lives on that server, so this Orca's tabs cannot name it.
  const terminal = terminalFlag
    ? await resolveRecipientReference(client, terminalFlag, {
        remote: Boolean(on),
        flag: '--terminal'
      })
    : terminalFlag
  return {
    task,
    ...(spec ? { spec } : {}),
    ...(taskTitle ? { taskTitle } : {}),
    ...(deps ? { deps } : {}),
    ...(parent ? { parent } : {}),
    // The host checks the caller is a bot's own chat and the item is open, then records it.
    ...(item ? { origin: `bot-item:${item}` } : {}),
    ...(forQuestion ? { forQuestion } : {}),
    // An empty --on/--worktree/--repo must fail: a dropped selector silently places the worker here.
    on,
    with: getOptionalStringFlag(flags, 'with'),
    role: getOptionalStringFlag(flags, 'role'),
    ...(flags.has('keep') ? { keep: true } : {}),
    weight: getOptionalStringFlag(flags, 'weight'),
    profile: getOptionalStringFlag(flags, 'profile'),
    ramMib: getOptionalSizeMibFlag(flags, 'ram', { nullable: false }) ?? undefined,
    diskMib: getOptionalSizeMibFlag(flags, 'disk', { nullable: false }) ?? undefined,
    cpu: optionalCpu(flags),
    needs: getOptionalStringFlag(flags, 'needs')
      ?.split(',')
      .map((part) => part.trim())
      .filter(Boolean),
    queueMs: getOptionalNonNegativeIntegerFlag(flags, 'queue-ms'),
    worktree: getPresentStringFlag(flags, 'worktree'),
    name: getPresentNonBlankStringFlag(flags, 'name'),
    repo,
    baseBranch:
      on || repo || client.isRemote
        ? baseBranch
        : await resolveCallerHeadBaseBranch(baseBranch, cwd),
    displayName: getOptionalStringFlag(flags, 'display-name'),
    comment: getOptionalStringFlag(flags, 'comment'),
    setup: getPresentNonBlankStringFlag(flags, 'setup'),
    agent: getPresentNonBlankStringFlag(flags, 'agent'),
    model,
    effort,
    terminal,
    retryOf: getPresentNonBlankStringFlag(flags, 'retry-of'),
    account: getOptionalStringFlag(flags, 'account'),
    timeoutMs: getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms'),
    run: getPresentNonBlankStringFlag(flags, 'run'),
    from: await resolveCoordinatorTerminalHandle(flags, client),
    devMode: isDevCliInvocation()
  }
}

function optionalCpu(flags: Map<string, string | boolean>): number | undefined {
  const raw = flags.get('cpu')
  if (raw === undefined) {
    return undefined
  }
  const cpu = Number(raw)
  if (typeof raw !== 'string' || !Number.isFinite(cpu) || cpu <= 0 || cpu > 256) {
    throw new RuntimeClientError('invalid_argument', '--cpu takes a number of CPUs, e.g. 2 or 0.5')
  }
  return cpu
}
