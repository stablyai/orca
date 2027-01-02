import * as z from 'zod'
import { salvagedOptional } from '#shared/validation/zod-salvage'

export const terminalComposerDraftSchema = z.looseObject({
  terminal: salvagedOptional(
    'terminal',
    z.looseObject({ draft: salvagedOptional('draft', z.string()) })
  )
})

// Only send.accepted === true proves delivery; malformed/missing envelopes must retain the writers’ not-delivered verdict.
export const terminalSendAcceptedSchema = z
  .looseObject({
    send: salvagedOptional(
      'send',
      z.looseObject({ accepted: salvagedOptional('accepted', z.boolean()) })
    )
  })
  .transform((reply) => reply.send?.accepted === true)

export const terminalInputSessionSchema = z
  .object({ inputSessionId: z.string().min(1).max(128).nullable() })
  .transform((reply) => reply.inputSessionId)

// Booleanize only exact true so malformed fields fall through to resubscribe; unread seq stays unconstrained.
export const terminalViewportUpdatedSchema = z
  .looseObject({
    updated: salvagedOptional('updated', z.boolean()),
    applied: salvagedOptional('applied', z.boolean())
  })
  .transform((reply) => ({ updated: reply.updated === true, applied: reply.applied === true }))

export const terminalAutoRestoreFitSchema = z.looseObject({ ms: z.number().nullable() })

export const terminalBufferClearedSchema = z
  .looseObject({ clear: z.looseObject({ cleared: z.boolean() }) })
  .transform((reply) => reply.clear.cleared)

// Only the host's own observation counts; anything unreadable is left for the probe to call unverifiable.
export const terminalProcessInspectionSchema = z
  .looseObject({
    process: z.looseObject({
      foregroundProcess: z.string().nullable(),
      hasChildProcesses: z.boolean(),
      childProcessEvidence: salvagedOptional(
        'childProcessEvidence',
        z.enum(['children', 'no-children', 'unverifiable'])
      ),
      idleShellProven: salvagedOptional('idleShellProven', z.literal(true))
    })
  })
  .transform((reply) => reply.process)

// Only an exact boolean answers; a malformed reply leaves the chat's last verdict standing.
// The host's chat watchdog verdict; a malformed one reads as absent so the running flag still counts.
const chatAgentWatchdogSchema = z
  .looseObject({
    phase: z.enum(['running', 'exited', 'restarting', 'gave-up']),
    exit: z
      .looseObject({
        exitCode: z.number().nullable(),
        cause: z.enum(['clean', 'interrupted', 'killed', 'crashed', 'gone']),
        oom: z.boolean()
      })
      .optional(),
    attempts: z.array(z.number()),
    nextAttemptAt: z.number().optional(),
    lastFailure: z.string().optional(),
    sessionId: z.string().nullable().optional(),
    transcriptPath: z.string().optional(),
    sessionFileMissing: z.literal(true).optional(),
    savedHistory: z.literal(true).optional()
  })
  .optional()
  .catch(undefined)

export type MobileChatAgentWatchdog = NonNullable<z.infer<typeof chatAgentWatchdogSchema>>

// Orca's saved history of a chat, for Restart with history once the agent's session file is gone.
export const terminalChatSavedHistorySchema = z
  .looseObject({ history: z.string().nullable().optional() })
  .transform((reply) => reply.history ?? null)

export const terminalAgentRunningSchema = z
  .looseObject({
    agentStatus: z.looseObject({
      isRunningAgent: z.boolean(),
      chatAgent: chatAgentWatchdogSchema,
      // Older hosts omit it and a suspended agent reads as gone, as before.
      suspended: z.boolean().optional().catch(undefined)
    })
  })
  .transform((reply) => ({
    running: reply.agentStatus.isRunningAgent,
    chatAgent: reply.agentStatus.chatAgent ?? null,
    suspended: reply.agentStatus.suspended === true
  }))

const PANE_AGENT_RESTART_REFUSALS = [
  'no_resume',
  'held_elsewhere',
  'suspended',
  'pane_unavailable',
  'no_launch_command',
  'failed'
] as const

// An unknown refusal from a newer host reads as a plain failure, not as an incompatible reply.
export const terminalAgentRestartSchema = z
  .looseObject({
    restart: z.looseObject({ ok: z.boolean(), reason: z.string().optional() })
  })
  .transform((reply) =>
    reply.restart.ok
      ? { ok: true as const }
      : {
          ok: false as const,
          reason:
            PANE_AGENT_RESTART_REFUSALS.find((reason) => reason === reply.restart.reason) ??
            'failed'
        }
  )
