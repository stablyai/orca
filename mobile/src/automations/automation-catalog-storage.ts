import * as z from 'zod'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import type { AutomationCatalog } from './use-automation-catalog'

// Kept apart from use-automation-catalog so the page's first-paint keys don't pull the screen into boot.

const storedCatalogSchema = z.object({
  rows: z.array(
    z.looseObject({
      automation: z.looseObject({
        id: z.string(),
        name: z.string(),
        prompt: z.string(),
        rrule: z.string()
      }),
      item: z.looseObject({
        automationId: z.string(),
        selector: z.looseObject({ kind: z.string() })
      })
    })
  ),
  capabilities: z.array(z.string()),
  epoch: z.string()
})

export const automationCatalogStorage: PersistedHostFamily<AutomationCatalog> = {
  family: 'automation.list',
  persist: {
    version: 1,
    dataSchema: z.custom<AutomationCatalog>(
      (catalog) => storedCatalogSchema.safeParse(catalog).success
    ),
    // No connection is named so: an earlier launch's rows never pass for this one's.
    strip: (catalog) => ({ ...catalog, epoch: '' })
  }
}
