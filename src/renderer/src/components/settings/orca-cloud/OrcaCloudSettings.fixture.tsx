import type { McpSyncStatus } from '../../../../../shared/agent-mcp-sync/mcp-sync-contract'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentApiKeysCloudDescription } from '../agent-api-keys/AgentApiKeysCloudDescription'
import { CloudSecretsPane } from '../cloud-secrets/CloudSecretsPane'
import { FIXTURE_NAMES, fixtureCloudSecretsApi } from '../cloud-secrets/cloud-secrets-fixture-data'
import { CloudMcpSyncPanel } from '../runtime-environments/cloud-mcp/CloudMcpSyncPanel'
import { SettingsSection } from '../section-layout/SettingsSection'
import { OrcaCloudMcpServersView, type OrcaCloudMcpWorkspace } from './OrcaCloudMcpServersPane'
import { OrcaCloudSignedOutNotice } from './OrcaCloudSignedOutNotice'
import { CloudConsoleLinkRowView } from './CloudConsoleLinkRow'

const noop = (): void => {}
const BARE_BODY = 'rounded-none border-0 bg-transparent p-0 shadow-none'

/** The pane as Settings draws it: page title and description over the bare body. */
function Page({
  id,
  title,
  description,
  children,
  bare = true
}: {
  id: string
  title: string
  description: React.ReactNode
  children?: React.ReactNode
  bare?: boolean
}): React.JSX.Element {
  return (
    <div className="bg-background px-8 py-6">
      <SettingsSection
        id={id}
        title={title}
        description={description}
        forceVisible
        bodyClassName={bare ? BARE_BODY : undefined}
      >
        {children}
      </SettingsSection>
    </div>
  )
}

const MCP_STATUS: McpSyncStatus = {
  environmentId: 'env-1',
  autoSync: true,
  running: false,
  lastSyncedAt: Date.UTC(2026, 10, 9, 16, 42),
  error: null,
  rows: [
    {
      key: 'claude:linear',
      agent: 'claude',
      name: 'linear',
      source: 'claude-user',
      transport: 'http',
      target: 'https://mcp.linear.app',
      included: true,
      state: 'synced',
      outcome: 'added'
    },
    {
      key: 'claude:figma-desktop',
      agent: 'claude',
      name: 'figma-desktop',
      source: 'claude-user',
      transport: 'stdio',
      target: 'figma-mcp',
      included: true,
      state: 'skipped',
      skipReason: 'local-command'
    },
    {
      key: 'codex:memory',
      agent: 'codex',
      name: 'memory',
      source: 'codex',
      transport: 'stdio',
      target: 'npx',
      included: true,
      state: 'synced',
      outcome: 'added'
    }
  ]
}

const ONE: OrcaCloudMcpWorkspace[] = [
  { runtimeId: 'rt-1', name: 'acme/web · fix-login', environmentId: 'env-1' }
]
const TWO: OrcaCloudMcpWorkspace[] = [
  ...ONE,
  { runtimeId: 'rt-2', name: 'acme/api · billing-webhooks', environmentId: 'env-2' }
]

function mcpPage(workspaces: OrcaCloudMcpWorkspace[] | null | 'failed'): React.JSX.Element {
  return (
    <Page
      id="cloud-mcp"
      title="MCP servers"
      description="MCP servers from Claude and Codex on this computer, synced to your cloud workspaces."
    >
      <OrcaCloudMcpServersView
        workspaces={workspaces}
        onRetry={noop}
        renderSync={(workspace, onlyOne) => (
          <CloudMcpSyncPanel
            status={{ ...MCP_STATUS, environmentId: workspace.environmentId }}
            expanded={onlyOne}
            onToggleExpanded={noop}
            onSyncNow={noop}
            onToggleServer={noop}
            onToggleAutoSync={noop}
          />
        )}
      />
    </Page>
  )
}

export const mcpOneWorkspace = defineFixture({ width: 784, render: () => mcpPage(ONE) })
export const mcpTwoWorkspaces = defineFixture({ width: 784, render: () => mcpPage(TWO) })
export const mcpNoneRunning = defineFixture({ width: 784, render: () => mcpPage([]) })
export const mcpLoading = defineFixture({ width: 784, render: () => mcpPage(null) })
export const mcpLoadFailed = defineFixture({ width: 784, render: () => mcpPage('failed') })

export const secretsPage = defineFixture({
  width: 784,
  render: () => (
    <Page
      id="cloud-secrets"
      title="Cloud secrets"
      description="Orca swaps model API keys and agent sign-ins in at the network edge, so the sandbox never sees them. Other secrets reach cloud workspaces as environment variables that anything in the sandbox can read."
    >
      <CloudSecretsPane
        api={fixtureCloudSecretsApi({})}
        repos={[{ key: 'github.com/acme/web', label: 'acme/web' }]}
        people={{ nameFor: (userId: string) => FIXTURE_NAMES[userId] ?? null }}
        onSetUpAgent={noop}
      />
    </Page>
  )
})

/** Billing is managed in the web console: the page keeps the plan's name and one link. */
export const billingPage = defineFixture({
  width: 784,
  render: () => (
    <Page
      id="cloud-billing"
      title="Plan & billing"
      description="Your Orca Cloud plan, sandbox hours and payment."
    >
      <CloudConsoleLinkRowView
        label="Team"
        description="Change your plan, see sandbox hours and invoices, and update payment."
        busy={false}
        onOpen={noop}
      />
    </Page>
  )
})

/** API keys and connected apps are managed in the web console: the page is one link row. */
export const apiKeysPage = defineFixture({
  width: 784,
  render: () => (
    <Page
      id="cloud-api-keys"
      title="API keys & connected apps"
      description="Keys for the Orca CLI and MCP clients, and the apps connected to your account. Managed in your browser."
    >
      <CloudConsoleLinkRowView
        label="API keys & connected apps"
        description="Create and revoke keys, and disconnect apps."
        busy={false}
        onOpen={noop}
      />
    </Page>
  )
})

const SIGNED_OUT: OrcaProfileAuthStatus = {
  activeProfileId: 'profile-1',
  configured: true,
  state: 'local',
  persistence: 'encrypted'
}

/** Signed out: each page's row says what it shows once signed in; one sign-in button. */
export const signedOut = defineFixture({
  width: 780,
  store: { orcaProfileAuthStatus: SIGNED_OUT },
  render: () => (
    <Page
      id="cloud-skills"
      title="Skills, agents & memory"
      description="Skills, slash commands, subagents, output styles and memory from Claude and Codex on this computer, synced to your cloud workspaces."
    >
      <OrcaCloudSignedOutNotice scope="skills" />
    </Page>
  )
})

export const signedOutEnvironments = defineFixture({
  width: 780,
  store: { orcaProfileAuthStatus: SIGNED_OUT },
  render: () => (
    <Page
      id="cloud-environments"
      title="Cloud environments"
      description="Your team’s repos and install script, built once into a saved environment so every cloud workspace starts with dependencies installed."
    >
      <OrcaCloudSignedOutNotice scope="environments" />
    </Page>
  )
})

/** A narrow settings column: the button wraps under the line instead of squeezing it. */
export const signedOutNarrow = defineFixture({
  width: 420,
  store: { orcaProfileAuthStatus: SIGNED_OUT },
  render: () => (
    <Page
      id="cloud-secrets"
      title="Cloud secrets"
      description="Model keys and agent sign-ins never enter the workspace."
    >
      <OrcaCloudSignedOutNotice scope="secrets" />
    </Page>
  )
})

export const sessionExpired = defineFixture({
  width: 780,
  store: { orcaProfileAuthStatus: { ...SIGNED_OUT, state: 'reconnect-required' } },
  render: () => (
    <Page
      id="cloud-secrets"
      title="Cloud secrets"
      description="Orca swaps model API keys and agent sign-ins in at the network edge, so the sandbox never sees them. Other secrets reach cloud workspaces as environment variables that anything in the sandbox can read."
    >
      <OrcaCloudSignedOutNotice scope="secrets" />
    </Page>
  )
})

export const sessionExpiredNarrow = defineFixture({
  width: 360,
  store: { orcaProfileAuthStatus: { ...SIGNED_OUT, state: 'reconnect-required' } },
  render: () => (
    <Page
      id="cloud-agent-sign-ins"
      title="Cloud agent sign-ins"
      description="Set up once. Every cloud workspace uses it."
    >
      <OrcaCloudSignedOutNotice scope="agent-sign-ins" />
    </Page>
  )
})

/** Settings › Agent API keys header: desktop keys are not for Orca Cloud; link to Cloud secrets. */
export const agentApiKeysHeader = defineFixture({
  width: 784,
  render: () => (
    <Page
      id="agent-api-keys"
      title="Agent API keys"
      description={<AgentApiKeysCloudDescription onOpenCloudSecrets={noop} />}
    />
  )
})
