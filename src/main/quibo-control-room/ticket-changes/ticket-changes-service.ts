import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  QuiboPostDiagramsResult,
  QuiboTicketChanges,
  QuiboTicketDiagramsState
} from '../../../shared/quibo/ticket-changes'
import type {
  QuiboGetTicketChangesArgs,
  QuiboGetTicketDiagramsArgs,
  QuiboMakeTicketDiagramsArgs,
  QuiboPostTicketDiagramsArgs
} from '../../../shared/rpc-contract/quibo/control-room-params'
import { postDiagramsComment } from './post-ticket-diagrams'
import { readTicketChangesWithPatch } from './read-ticket-changes'
import { loadTicketDiagrams, saveTicketDiagrams, ticketDiagramsKey } from './ticket-diagram-store'
import { writeTicketDiagrams } from './write-ticket-diagrams'

/** Running and failed runs only; a restart ends both. */
const runs = new Map<string, Exclude<QuiboTicketDiagramsState['run'], { state: 'idle' }>>()

export async function getQuiboTicketChanges(
  args: QuiboGetTicketChangesArgs,
  runtime: OrcaRuntimeService
): Promise<QuiboTicketChanges> {
  return (await readTicketChangesWithPatch(runtime, args)).changes
}

export async function getQuiboTicketDiagrams(
  args: QuiboGetTicketDiagramsArgs
): Promise<QuiboTicketDiagramsState> {
  const key = ticketDiagramsKey(args)
  // The run is read first, so a finished one is never reported without its diagrams.
  const run = runs.get(key) ?? { state: 'idle' }
  return { run, diagrams: await loadTicketDiagrams(key) }
}

async function make(
  key: string,
  args: QuiboMakeTicketDiagramsArgs,
  runtime: OrcaRuntimeService
): Promise<void> {
  const read = await readTicketChangesWithPatch(runtime, args)
  if (!read.readPatch) {
    throw new Error(
      read.changes.status === 'unavailable' ? read.changes.error : 'There is nothing to compare.'
    )
  }
  if (read.changes.files.length === 0) {
    throw new Error('There is nothing to compare.')
  }
  await saveTicketDiagrams(key, await writeTicketDiagrams(runtime, args.title, key, read))
}

/** Starts the agent and answers at once; the caller follows it with `getQuiboTicketDiagrams`. */
export async function makeQuiboTicketDiagrams(
  args: QuiboMakeTicketDiagramsArgs,
  runtime: OrcaRuntimeService
): Promise<QuiboTicketDiagramsState> {
  const key = ticketDiagramsKey(args)
  if (runs.get(key)?.state !== 'running') {
    runs.set(key, { state: 'running', startedAt: new Date().toISOString() })
    void make(key, args, runtime).then(
      () => runs.delete(key),
      (error: unknown) =>
        runs.set(key, {
          state: 'failed',
          error: error instanceof Error ? error.message : String(error)
        })
    )
  }
  return getQuiboTicketDiagrams(args)
}

export async function postQuiboTicketDiagrams(
  args: QuiboPostTicketDiagramsArgs
): Promise<QuiboPostDiagramsResult> {
  const diagrams = await loadTicketDiagrams(ticketDiagramsKey(args))
  return diagrams
    ? postDiagramsComment(args.prUrl, diagrams)
    : { ok: false, error: 'There are no diagrams to post yet.' }
}
