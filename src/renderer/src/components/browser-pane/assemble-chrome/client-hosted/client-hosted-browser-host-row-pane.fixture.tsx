import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ClientHostedBrowserHostRowPane } from './client-hosted-browser-host-row-pane'

const row = {
  browserPageId: 'page-1',
  worktreeId: 'folder:home-1',
  url: 'https://example.com/',
  title: 'Example',
  loading: false,
  browserHostClientId: 'client-1',
  hostDeviceName: 'Priya’s MacBook',
  hostAbsent: false
}

export const pairedDesktop = defineFixture({
  width: 560,
  render: () => (
    <div className="relative h-56">
      <ClientHostedBrowserHostRowPane row={row} />
    </div>
  )
})

export const teammate = defineFixture({
  width: 560,
  render: () => (
    <div className="relative h-56">
      <ClientHostedBrowserHostRowPane row={row} teammate={{ name: 'Priya Shah' }} />
    </div>
  )
})
