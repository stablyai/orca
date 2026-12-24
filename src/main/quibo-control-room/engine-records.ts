import { z } from 'zod'
import {
  QuiboTicketFactsSchema,
  QuiboTicketLastRunSchema,
  QuiboTicketPlaceSchema,
  QuiboTicketPullRequestSchema
} from '../../shared/quibo/ticket-facts-schema'
import { QuiboExternalTicketSchema } from '../../shared/quibo/external-ticket-schema'
import { STANDING_ROLES } from '../../shared/quibo/standing-roles'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

// Only the fields the control room reads; engines of other versions may omit the nullish ones.
export const EngineConnectInfoSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.number().nullish(),
    actor: z
      .object({
        kind: z.string().nullish(),
        role: z.string().nullish(),
        machineId: z.string().nullish(),
        memberId: z.string().nullish()
      })
      .nullish()
  })
)

export const EngineTicketsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string(),
      number: z.number(),
      title: z.string(),
      body: z.string().nullish(),
      status: z.string(),
      reason: z.string().nullish(),
      workflowName: z.string().nullish(),
      // Older engines do not send it.
      awaitingLaunch: z.boolean().nullish(),
      internal: z.boolean().nullish(),
      assignedTo: z.enum(STANDING_ROLES).nullish().catch(null),
      projectId: z.string().nullish(),
      groupId: z.string().nullish(),
      heldBy: z.string().nullish(),
      externalId: z.string().nullish(),
      externalKey: z.string().nullish(),
      external: QuiboExternalTicketSchema.nullish().catch(null),
      createdAt: z.string().nullish(),
      updatedAt: z.string(),
      facts: QuiboTicketFactsSchema.nullish().catch(null),
      pullRequest: QuiboTicketPullRequestSchema.nullish().catch(undefined),
      lastRun: QuiboTicketLastRunSchema.nullish().catch(undefined),
      place: QuiboTicketPlaceSchema.nullish().catch(undefined)
    })
  )
)

export const EngineApprovalsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string(),
      ticketId: z.string(),
      kind: z.string().nullish(),
      summary: z.string().nullish(),
      decision: z.string().nullish(),
      step: z.string().nullish(),
      // Older engines do not send it.
      approver: z.string().nullish(),
      createdAt: z.string().nullish()
    })
  )
)

export const EngineClaimsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      ticketId: z.string(),
      machineId: z.string(),
      role: z.string().nullish(),
      claimedAt: z.string().nullish(),
      expiresAt: z.string().nullish()
    })
  )
)

export const EngineMachinesSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.string().nullish(),
      runAgents: z.boolean().nullish(),
      maxConcurrent: z.number().int().positive().nullish().catch(null),
      lastSeenAt: z.string().nullish(),
      lastConnectedAt: z.string().nullish(),
      connected: z.boolean().nullish(),
      blockedReason: z.string().nullish()
    })
  )
)

export const EngineProjectsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string().nullish(),
      name: z.string().nullish(),
      // A checkout path or a remote URL.
      repo: z.string().nullish(),
      folder: z.string().nullish()
    })
  )
)

export type EngineConnectInfo = z.infer<typeof EngineConnectInfoSchema>
export type RawEngineTicket = z.infer<typeof EngineTicketsSchema>[number]
export type RawEngineApproval = z.infer<typeof EngineApprovalsSchema>[number]
export type RawEngineClaim = z.infer<typeof EngineClaimsSchema>[number]
export type RawEngineMachine = z.infer<typeof EngineMachinesSchema>[number]
export type RawEngineProject = z.infer<typeof EngineProjectsSchema>[number]
