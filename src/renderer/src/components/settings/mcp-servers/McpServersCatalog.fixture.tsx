import { defineFixture } from '../../../component-fixtures/component-fixture'
import { MCP_SERVER_CATALOG } from '../../../../../shared/mcp-servers/mcp-server-catalog'
import { McpServersCatalog } from './McpServersCatalog'

export const sunoCatalogRow = defineFixture({
  width: 560,
  render: () => (
    <div className="settings-view-shell bg-background p-6">
      <McpServersCatalog
        view="all"
        query=""
        entries={MCP_SERVER_CATALOG.filter((entry) => entry.id === 'suno-cn')}
        servers={[]}
        onAdd={() => {}}
        onCustom={() => {}}
        onManage={() => {}}
        noMatch={null}
      />
    </div>
  )
})
