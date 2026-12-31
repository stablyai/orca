import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '#shared/validation/zod-salvage'

// Guarded capabilities may be absent; keep idempotency policy unknown for the caller’s distinct absent/null/object cases.
export const taskRuntimeStatusSchema = z.looseObject({
  capabilities: salvagedOptional('capabilities', salvagingArray(z.string())),
  worktreeCreateIdempotency: z.unknown().optional(),
  hostPlatform: salvagedOptional('hostPlatform', z.string())
})

// Persisted UI state is advisory: unreadable payloads hydrate defaults instead of failing the other request-group legs.
// Forward opaque trust/resume data for field-level narrowing at consumers.
export const taskUiStateSchema = z
  .looseObject({
    ui: salvagedOptional(
      'ui',
      z.looseObject({
        taskResumeState: z.unknown().optional(),
        trustedOrcaHooks: z.unknown().optional()
      })
    )
  })
  .nullish()
  .catch(undefined)
  .transform((reply) => reply?.ui)

// Advisory preflight must decode nullish replies as not installed; reader refusal would fail the whole hydration.
const cliStatusSchema = z.looseObject({ installed: salvagedOptional('installed', z.boolean()) })
export const taskPreflightSchema = z
  .looseObject({
    gh: salvagedOptional('gh', cliStatusSchema),
    glab: salvagedOptional('glab', cliStatusSchema)
  })
  .catch({ gh: undefined, glab: undefined })

// Nullish Linear probes mean not connected; workspace ids let hydration open on the selected stream before context loads.
export const taskLinearStatusSchema = z
  .looseObject({
    connected: salvagedOptional('connected', z.boolean()),
    selectedWorkspaceId: salvagedOptional('selectedWorkspaceId', z.string().nullable()),
    activeWorkspaceId: salvagedOptional('activeWorkspaceId', z.string().nullable()),
    credentialError: salvagedOptional('credentialError', z.string()),
    workspaces: salvagedOptional(
      'workspaces',
      salvagingArray(
        z.looseObject({
          id: z.string(),
          credentialError: salvagedOptional('credentialError', z.string())
        })
      )
    )
  })
  .catch({
    connected: undefined,
    selectedWorkspaceId: undefined,
    activeWorkspaceId: undefined,
    credentialError: undefined,
    workspaces: undefined
  })

// These write bodies are unread; requiring members would introduce failures no consumer previously observed.
export const taskPreferenceWriteSchema = z.unknown()
