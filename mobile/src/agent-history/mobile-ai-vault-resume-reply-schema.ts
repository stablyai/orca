import * as z from 'zod'
import { AiVaultSessionMovedToSchema } from '#shared/ai-vault/contracts/ai-vault-session-moved-to'
import { salvagedOptional } from '#shared/validation/zod-salvage'

// Older hosts may return no repin data; retain exact boolean/string guards.
export const aiVaultResumePreparationSchema = z
  .looseObject({
    useRealCodexHome: salvagedOptional('useRealCodexHome', z.boolean()),
    chatFolder: z.object({ movedTo: AiVaultSessionMovedToSchema }).optional(),
    substituteCodexHome: salvagedOptional('substituteCodexHome', z.string()),
    installedAgentCommand: salvagedOptional('installedAgentCommand', z.string())
  })
  .nullish()
