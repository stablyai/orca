// Preload switch-on layout-owner bundles in Vitest only when the switch is enabled (or mocked on).
import { beforeAll } from 'vitest'
import { preloadRegisteredLayoutOwners } from '../../../../src/shared/workspace-layout/layout-owner-preload-hooks'

beforeAll(async () => {
  const { ORCA_LAYOUT_OWNER_IS_MAIN } =
    await import('../../../../src/shared/workspace-layout/layout-owner-switch')
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    await preloadRegisteredLayoutOwners()
  }
})
