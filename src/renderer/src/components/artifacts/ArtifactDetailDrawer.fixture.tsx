import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ArtifactDetailDrawer } from './ArtifactDetailDrawer'

const DAY_MS = 24 * 60 * 60 * 1000

const ITEM: ArtifactListItem = {
  shareUrl: 'https://example.com/a/sample-report',
  artifact: {
    version: 1,
    slug: 'sample-report',
    title: 'Mock dashboard report',
    originalFileName: null,
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt: new Date(Date.now() - 2 * DAY_MS).toISOString(),
    updatedAt: new Date(Date.now() - DAY_MS).toISOString(),
    expiresAt: new Date(Date.now() + 20 * DAY_MS).toISOString(),
    byteSize: 18_406,
    deletedAt: null
  }
}

// No webview outside Electron, so the preview settles on its unavailable state inside the frame.
function stubNoPartition(): void {
  const browser: unknown = window.api.browser
  Reflect.set(window.api, 'browser', {
    ...(typeof browser === 'object' ? browser : {}),
    sessionResolvePartition: async () => null
  })
}

export const open = defineFixture({
  width: 960,
  setup: stubNoPartition,
  render: () => (
    <div style={{ height: 520 }}>
      <ArtifactDetailDrawer
        item={ITEM}
        localSourcePath="/sample/reports/dashboard.html"
        deleting={false}
        deleteDisabled={false}
        onClose={() => {}}
        onClosed={() => {}}
        onDelete={() => {}}
      />
    </div>
  )
})
