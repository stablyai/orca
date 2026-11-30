// Preload switch-on layout-owner bundles in Vitest only when the switch is enabled.
import { beforeAll } from 'vitest'
import { preloadRegisteredLayoutOwners } from '../../../../src/shared/workspace-layout/layout-owner-preload-hooks'

beforeAll(async () => {
  await preloadRegisteredLayoutOwners()
})
