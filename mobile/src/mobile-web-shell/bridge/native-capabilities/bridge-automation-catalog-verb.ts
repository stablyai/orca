import * as z from 'zod'

// Read-only: the paired desktop's automation list as the HarmonyOS shell kept it, so a page opens with
// it while offline. iOS and Android share a query client with Home and never ask.
export const BRIDGE_AUTOMATION_CATALOG_VERB = 'native.automation.catalog.read'

export const automationCatalogReadResultSchema = z
  .strictObject({ result: z.looseObject({}), readAt: z.number().int().positive() })
  .nullable()
