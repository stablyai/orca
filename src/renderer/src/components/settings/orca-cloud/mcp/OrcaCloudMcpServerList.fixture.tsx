// Settings › MCP servers, Orca Cloud part, signed in: the team's and your servers with scope pills.
// settings/orca-cloud/mcp/OrcaCloudMcpServerList:<state>.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { CloudMcpServerView } from '../../../../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import { OrcaCloudMcpServerList } from './OrcaCloudMcpServerList'
import type { OrcaCloudMcp } from './use-orca-cloud-mcp'

function server(patch: Partial<CloudMcpServerView> & Pick<CloudMcpServerView, 'id' | 'name'>) {
  return {
    owner: 'org',
    projectId: null,
    transport: 'http',
    url: 'https://mcp.linear.app/mcp',
    command: null,
    args: [],
    headers: [],
    envNames: [],
    auth: 'none',
    agentsOff: [],
    revision: 1,
    canWrite: true,
    updatedAt: 0,
    updatedBy: 'u_dana',
    ...patch
  } satisfies CloudMcpServerView
}

const done = async (): Promise<null> => null
const cloud: OrcaCloudMcp = {
  current: {
    state: 'ready',
    list: {
      canWriteOrg: true,
      servers: [
        server({
          id: 'mcp_linear',
          name: 'linear',
          auth: 'oauth',
          signIn: { signedInBy: 'u_dana', signedInAt: 0 }
        }),
        server({
          id: 'mcp_sentry',
          name: 'sentry',
          owner: 'you',
          url: 'https://mcp.sentry.dev/mcp',
          auth: 'headers',
          headers: [{ name: 'Authorization', hasValue: true }]
        })
      ]
    }
  },
  reload: () => {},
  publish: done,
  update: done,
  remove: done,
  signOut: done
}

export const signedIn = defineFixture({
  width: 784,
  render: () => (
    <div className="bg-background px-8 py-6">
      <OrcaCloudMcpServerList cloud={cloud} />
    </div>
  )
})
