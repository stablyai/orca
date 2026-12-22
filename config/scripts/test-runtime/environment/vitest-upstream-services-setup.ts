import { vi } from 'vitest'
import type * as UpstreamServices from '../../../../src/shared/upstream-services'

// Why: upstream's suites cover feed and upload behavior that Quibo builds switch off.
vi.mock('../../../../src/shared/upstream-services', async (importOriginal) => ({
  ...(await importOriginal<typeof UpstreamServices>()),
  isUpstreamUpdateFeedEnabled: () => true,
  isUpstreamReportUploadEnabled: () => true,
  isUpstreamStarPromptEnabled: () => true,
  isUpstreamPluginCatalogSeedEnabled: () => true,
  isUpstreamOAuthClientDocumentEnabled: () => true
}))
