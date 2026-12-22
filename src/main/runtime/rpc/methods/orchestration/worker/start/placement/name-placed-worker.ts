import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { WorkerStructuredSession } from './worker-surface-factory'

/** Names a placed worker as a user rename, so auto-titles leave it and a later rename replaces it.
 *  Returns a warning instead of throwing: the worker already runs. */
export async function namePlacedWorker(args: {
  runtime: Pick<OrcaRuntimeService, 'renameTerminal'>
  name: string | undefined
  terminalHandle: string
  structuredSession: WorkerStructuredSession | null
}): Promise<string | undefined> {
  const { name, structuredSession } = args
  if (!name) {
    return undefined
  }
  try {
    if (structuredSession) {
      const renamed = await structuredSession.host.setUserConversationName(
        structuredSession.identity.sessionId,
        name,
        'rename'
      )
      // A chat refuses some names by answering, not by throwing.
      return renamed?.applied ? undefined : notNamed(name, 'the chat did not take it')
    }
    await args.runtime.renameTerminal(args.terminalHandle, name)
    return undefined
  } catch (error) {
    return notNamed(name, error instanceof Error ? error.message : String(error))
  }
}

function notNamed(name: string, reason: string): string {
  return `The worker started but was not named "${name}": ${reason}`
}

/** An older paired server would drop `--worker-name` silently, so refuse before any effect. */
export function assertServerNamesWorkers(serverName: string, supported: boolean): void {
  if (!supported) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${serverName} does not support --worker-name; update it or omit the flag. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
