import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { sliceTailAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { AcpBackgroundTaskUpdate } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

const commandInputSchema = lazyZodSchema(() => z.looseObject({ command: z.string().trim().min(1) }))
const rawExitCodeSchema = lazyZodSchema(() => z.looseObject({ exitCode: z.number().int().safe() }))
const BACKGROUND_REPORT_MAX_CHARS = 500

// Unverifiable and hidden inferred entries may never report a terminal status; bound their
// idle hold so an abandoned call cannot pin an idle session forever.
export const UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS = 60 * 60_000

export type ActiveBackgroundedCall =
  | { state: 'running'; turn?: string; liveInTurn: boolean; holdUntil?: number }
  | {
      state: 'unverifiable'
      update: AcpBackgroundTaskUpdate
      liveInTurn: boolean
      holdUntil: number
    }

export type SettledBackgroundedCall = {
  state: 'settled'
  update: AcpBackgroundTaskUpdate
  liveInTurn: boolean
}

export function parseBackgroundCommand(input: unknown): string | undefined {
  return commandInputSchema.safeParse(input).data?.command
}

export function parseBackgroundExitCode(rawOutput: unknown): number | undefined {
  return rawExitCodeSchema.safeParse(rawOutput).data?.exitCode
}

/** The output's end, which usually holds the result or error, led by an ellipsis when earlier output was cut. */
export function backgroundOutputTail(output: string | undefined): string | undefined {
  if (output === undefined || output.length <= BACKGROUND_REPORT_MAX_CHARS) {
    return output
  }
  // Escaped: the orcad server bundle must stay ASCII.
  return `\u2026${sliceTailAtCodeUnitLimit(output, BACKGROUND_REPORT_MAX_CHARS - 1)}`
}

export function settledBackgroundTaskUpdate(
  normalized: ToolCallUpdate,
  at: number,
  readOutput: (update: ToolCallUpdate) => string | undefined
): AcpBackgroundTaskUpdate {
  const exitCode = parseBackgroundExitCode(normalized.rawOutput)
  const failed = normalized.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
  const report = backgroundOutputTail(readOutput(normalized)?.trim())
  return {
    taskId: normalized.toolCallId,
    state: failed ? 'blocked' : 'done',
    settledAt: at,
    ...(report ? (failed ? { error: report } : { summary: report }) : {})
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
