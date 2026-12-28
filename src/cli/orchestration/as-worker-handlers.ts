import {
  DISPATCH_CAPABILITY_ENV,
  ownDispatchCapability
} from '#shared/orchestration/dispatch-capability'
import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { ORCHESTRATION_AS_WORKER_COMMAND_SPECS } from '../specs/orchestration-as-worker-specs'
import { ORCHESTRATION_HANDLERS } from './orchestration-handlers'
import { resolveInvokedCliCommand } from './recovery/runtime-compatibility'

/** `orchestration as-worker <verb>` is `orchestration <verb>` sent with the worker's own credential. */
export const AS_WORKER_HANDLERS: Record<string, CommandHandler> = Object.fromEntries(
  ORCHESTRATION_AS_WORKER_COMMAND_SPECS.map(({ path }): [string, CommandHandler] => [
    path.join(' '),
    (ctx) => {
      rejectRemoteSelectionFlags(
        ctx.flags,
        'as-worker; it reports to the Orca that started the worker'
      )
      return ORCHESTRATION_HANDLERS[`orchestration ${path[2]}`]({
        ...ctx,
        // Unnamed, a handler would ask Orca which terminal this is. A name given is Orca's to check.
        flags: new Map([['from', 'self'], ['terminal', 'self'], ...ctx.flags]),
        client: new RuntimeClient(
          undefined,
          undefined,
          null,
          null,
          // A sandbox lets the command out by its plain name; by path, Claude Code keeps it in.
          resolveInvokedCliCommand(),
          ctx.rawArgs,
          false,
          readDispatchCapability()
        )
      })
    }
  ])
)

function readDispatchCapability(): string {
  const capability = ownDispatchCapability(process.env)
  if (!capability) {
    throw new RuntimeClientError(
      'dispatch_capability_missing',
      `This process has no worker credential of its own (${DISPATCH_CAPABILITY_ENV}). Orca gives one to a Codex or Claude Code worker it starts in a terminal; from any other process, use the same command without as-worker. \`orca skills get orchestration --reference sandboxed-workers\` lists the workers that get none.`
    )
  }
  return capability
}
