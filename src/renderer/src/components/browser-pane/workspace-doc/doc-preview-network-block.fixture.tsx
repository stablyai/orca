import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DocPreviewNetworkBlockedBanner } from './doc-preview-network-block'

export const oneRequest = defineFixture({
  width: 720,
  render: () => (
    <DocPreviewNetworkBlockedBanner
      blocked={{ count: 1, hosts: ['cdn.example.com'] }}
      onOpenExternally={() => {}}
    />
  )
})

export const threeHosts = defineFixture({
  width: 1000,
  render: () => (
    <DocPreviewNetworkBlockedBanner
      blocked={{
        count: 5,
        hosts: ['cdn.example.com', 'fonts.example.com', 'images.example.com']
      }}
      onOpenExternally={() => {}}
    />
  )
})

export const narrowOverflow = defineFixture({
  width: 420,
  render: () => (
    <DocPreviewNetworkBlockedBanner
      blocked={{
        count: 24,
        hosts: [
          'cdn.example.com',
          'fonts.example.com',
          'images.example.com',
          'api.example.com',
          'stats.example.com'
        ]
      }}
      onOpenExternally={() => {}}
    />
  )
})
