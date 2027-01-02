import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { AcpBackgroundTaskUpdate } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

const commandInputSchema = lazyZodSchema(() => z.looseObject({ command: z.string().trim().min(1) }))
const rawExitCodeSchema = lazyZodSchema(() => z.looseObject({ exitCode: z.number().int().safe() }))
const BACKGROUND_REPORT_MAX_CHARS = 500

// Unverifiable and hidden inferred entries may never report a terminal status; bound their
// idle hold so an abandoned call cannot pin an idle session forever.
export const UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS = 60 * 60_000

export type ActiveBackgroundedCall =
  | {
      state: 'running'
      turn?: string
      liveInTurn: boolean
      holdUntil?: number
      name?: string
      command?: boolean
    }
  | {
      state: 'unverifiable'
      update: AcpBackgroundTaskUpdate
      liveInTurn: boolean
      holdUntil: number
      name?: string
      command?: boolean
    }

export type SettledBackgroundedCall = {
  state: 'settled'
  update: AcpBackgroundTaskUpdate
  liveInTurn: boolean
  name?: string
  command?: boolean
}

export function parseBackgroundCommand(input: unknown): string | undefined {
  return commandInputSchema.safeParse(input).data?.command
}

function parseBackgroundExitCode(rawOutput: unknown): number | undefined {
  return rawExitCodeSchema.safeParse(rawOutput).data?.exitCode
}

/** The output's end, which usually holds the result or error, led by an ellipsis when earlier output was cut. */
function backgroundOutputTail(output: string | undefined): string | undefined {
  if (output === undefined || output.length <= BACKGROUND_REPORT_MAX_CHARS) {
    return output
  }
  // Escaped: the orcad server bundle must stay ASCII.
  return `\u2026${sliceTailAtCodeUnitLimit(output, BACKGROUND_REPORT_MAX_CHARS - 1)}`
}

export function settledBackgroundTaskUpdate(
  normalized: ToolCallUpdate,
  at: number,
  readOutput: (update: ToolCallUpdate) => string | undefined,
  stopped: (exitCode: number | undefined, output: string | undefined) => boolean
): AcpBackgroundTaskUpdate {
  const exitCode = parseBackgroundExitCode(normalized.rawOutput)
  const failed = normalized.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
  const output = readOutput(normalized)
  const report = backgroundOutputTail(output?.trim())
  const state = !failed ? 'done' : stopped(exitCode, output) ? 'idle' : 'blocked'
  return {
    taskId: normalized.toolCallId,
    state,
    settledAt: at,
    ...(report ? (state === 'blocked' ? { error: report } : { summary: report }) : {})
  }
}

/** Completed agent kills in the current turn; each turns at most one matching termination into a stop. */
export class PendingAgentTaskKills {
  private count = 0

  note(): void {
    this.count += 1
  }

  reset(): void {
    this.count = 0
  }

  take(isTermination: boolean | undefined): boolean {
    if (this.count === 0 || isTermination !== true) {
      return false
    }
    this.count -= 1
    return true
  }
}

export function touchRunningBackgroundHolds(
  active: ReadonlyMap<string, ActiveBackgroundedCall>,
  at: number
): void {
  const next = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
  for (const entry of active.values()) {
    if (entry.state === 'running' && entry.holdUntil !== undefined && next > entry.holdUntil) {
      entry.holdUntil = next
    }
  }
}

/** Settles unverifiable entries whose hold expired; true while any hold is still live. */
export function pruneExpiredUnverifiedHolds(
  active: ReadonlyMap<string, ActiveBackgroundedCall>,
  now: number,
  settle: (
    taskId: string,
    entry: Extract<ActiveBackgroundedCall, { state: 'unverifiable' }>
  ) => void
): boolean {
  let found = false
  for (const [taskId, entry] of active) {
    if (entry.state !== 'unverifiable') {
      continue
    }
    if (now < entry.holdUntil) {
      found = true
    } else {
      settle(taskId, entry)
    }
  }
  return found
}
