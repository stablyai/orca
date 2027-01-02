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
          onToggleEnabled={() => {}}
          onOpen={() => {}}
          onEnterKey={() => {}}
        />
        <McpServerListRow
          name="linear"
          detail="https://mcp.linear.app/mcp"
          line="mcp.linear.app"
          status={{ label: 'Sign in again', tone: 'attention', replacesLine: false }}
          summary="All agents · All workspaces"
          onToggleEnabled={() => {}}
          onOpen={() => {}}
          onSignIn={() => {}}
        />
      </div>
      <McpKeyMissingRow onEnterKey={() => {}} />
    </div>
  )
})

/** Enabled rows alongside a globally disabled row (dimmed, "Off", switch off, scope kept on hover). */
export const enabledAndDisabled = defineFixture({
  width: 720,
  render: () => (
    <div className="settings-view-shell bg-background p-6">
      <div className="divide-y divide-border rounded-xl border border-border bg-card/50 px-4">
        <McpServerListRow
          name="linear"
          detail="https://mcp.linear.app/mcp"
          line="mcp.linear.app"
          status={{ label: 'Signed in', tone: 'success', replacesLine: false }}
          summary="All agents · Only web-app, api"
          onToggleEnabled={() => {}}
          onOpen={() => {}}
        />
        <McpServerListRow
          name="postgres"
          detail="npx -y @modelcontextprotocol/server-postgres"
          line="npx -y @modelcontextprotocol/server-postgres"
          status={null}
          summary="2 of 4 agents"
          onToggleEnabled={() => {}}
          onOpen={() => {}}
        />
        <McpServerListRow
          name="github"
          detail="https://api.githubcopilot.com/mcp/"
          line="api.githubcopilot.com/mcp/"
          status={{ label: 'Needs sign-in', tone: 'attention', replacesLine: false }}
          summary="All agents · Only web-app"
          disabled
          onToggleEnabled={() => {}}
          onOpen={() => {}}
          onSignIn={() => {}}
        />
      </div>
    </div>
  )
})
