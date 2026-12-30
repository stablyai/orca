import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpAgentTaskKill } from './acp-background-task-kill-dialect'

// agy ends a run_command the agent killed with manage_task(Action: kill) exactly as a user's cancel:
// status failed, exit_code -1, "Command was terminated by signal or canceled." (agy acp 1.6, #72911).
// The kill names no call id, so the handoff pairs each completed kill with one such termination in its turn.
// shortcut: matched on that captured sentence; add wording variants when a capture shows them.
// A pre-tool hook that changed the call puts its own paragraph first.
const TERMINATED =
  /^(?:A pre-tool hook changed the arguments of this tool call before it ran\.[^\n]*\n\s*\n)?Command was terminated by signal or canceled\./
const killSchema = lazyZodSchema(() => z.looseObject({ Action: z.literal('kill') }))

export const ANTIGRAVITY_AGENT_TASK_KILL: AcpAgentTaskKill = {
  isKill: (call) =>
    call.name === 'manage_task' &&
    call.state === 'completed' &&
    killSchema.safeParse(call.input).success,
  isTermination: (update, exitCode, output) =>
    update.status === 'failed' && exitCode === -1 && output !== undefined && TERMINATED.test(output)
}
