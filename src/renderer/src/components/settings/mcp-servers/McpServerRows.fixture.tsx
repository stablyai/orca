import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { McpDiscoveredRow, McpKeyMissingRow, McpServerListRow } from './McpServerRows'

const found = {
  detail: '',
  transport: 'http' as const,
  files: [],
  projectNames: [],
  movable: true
}

/** "In your agents": Move takes GitHub out of Claude Code and Codex; Figma lives only in Gemini CLI,
 *  which Orca never launches with its list, so its row offers Copy. */
export const inYourAgents = defineFixture({
  width: 720,
  render: () => (
    <div className="settings-view-shell bg-background p-6">
      <McpDiscoveredRow
        server={{
          ...found,
          key: 'github',
          name: 'github',
          detail: 'https://api.githubcopilot.com/mcp/',
          agents: ['claude', 'codex', 'gemini'],
          removesFrom: ['claude', 'codex']
        }}
        busy={false}
        onMove={() => {}}
        onCopy={() => {}}
      />
      <McpDiscoveredRow
        server={{
          ...found,
          key: 'figma',
          name: 'figma',
          detail: 'https://mcp.figma.com/mcp',
          agents: ['gemini'],
          removesFrom: []
        }}
        busy={false}
        onMove={() => {}}
        onCopy={() => {}}
      />
    </div>
  )
})

/** Lost key vs lost OAuth sign-in: a key-only server prompts Enter key rather than Sign in. */
export const lostCredentials = defineFixture({
  width: 720,
  render: () => (
    <div className="settings-view-shell space-y-6 bg-background p-6">
      <div className="divide-y divide-border rounded-xl border border-border bg-card/50 px-4">
        <McpServerListRow
          name="ai-memory"
          detail="http://ai-memory:49374/mcp"
          line="ai-memory:49374/mcp"
          status={{ label: 'Saved key is missing', tone: 'attention', replacesLine: false }}
          summary="All agents · All workspaces"
          onOpen={() => {}}
          onEnterKey={() => {}}
        />
        <McpServerListRow
          name="linear"
          detail="https://mcp.linear.app/mcp"
          line="mcp.linear.app"
          status={{ label: 'Sign in again', tone: 'attention', replacesLine: false }}
          summary="All agents · All workspaces"
          onOpen={() => {}}
          onSignIn={() => {}}
        />
      </div>
      <McpKeyMissingRow onEnterKey={() => {}} />
    </div>
  )
})

export const duplicateCommands = defineFixture({
  interact: async () => {
    await setRendererUiLanguage('en')
  },
  width: 720,
  render: () => (
    <div className="settings-view-shell bg-background p-6">
      <div className="divide-y divide-border rounded-xl border border-border bg-card/50 px-4">
        <McpServerListRow
          name="docs-search"
          matchingProcesses={4}
          detail="node /tools/docs-search.js"
          line="node /tools/docs-search.js"
          status={null}
          summary="All agents · All workspaces"
          onOpen={() => {}}
        />
        <McpServerListRow
          name="linear"
          detail="https://mcp.linear.app/mcp"
          line="mcp.linear.app"
          status={null}
          summary="All agents · All workspaces"
          onOpen={() => {}}
        />
      </div>
    </div>
  )
})
