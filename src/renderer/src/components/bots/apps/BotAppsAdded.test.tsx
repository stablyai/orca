// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { botToolAppsOf } from '#shared/bots/connectors/bot-connector-entries'
import { BotAppsAddedList } from './BotAppsAdded'
import { DIRECT_APPS } from './bot-app-catalog'
import { mcpAppRow } from './bot-tool-apps'

afterEach(cleanup)

const workNotes = { name: 'work-notes', detail: 'https://mcp.notion.com/mcp', remote: true }

// The row shows the app's own name, so the name the user gave it must still find it.
it.each(['work-notes', 'work notes', 'Notion'])(
  'finds an app saved as work-notes by %s',
  (query) => {
    const toolApps = botToolAppsOf([workNotes], {})
    const direct = DIRECT_APPS.flatMap((app) =>
      app.route === 'mcp' ? [mcpAppRow(app, toolApps)] : []
    )
    render(
      <BotAppsAddedList
        sources={{
          direct: direct.filter((row) => row.added),
          byUrl: [],
          webhooks: false,
          composio: []
        }}
        query={query}
        renderDirect={(row) => <p>{row.name}</p>}
        onManage={() => {}}
        empty={<p>No match</p>}
      />
    )
    expect(screen.getByText('Notion')).toBeTruthy()
  }
)
