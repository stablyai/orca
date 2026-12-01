import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WorktreeCardPortRows } from './WorktreeCardPortRows'
import type { WorkspacePort } from '../../../../../../shared/workspace/ports/workspace-ports'

const owner = {
  worktreeId: 'wt-1',
  repoId: 'repo-1',
  displayName: 'mobile-app',
  path: '/repo/mobile-app',
  confidence: 'cwd' as const
}

function port(
  number: number,
  processName: string,
  advertised?: { url: string; ptyId: string }
): WorkspacePort {
  return {
    id: `127.0.0.1:${number}`,
    bindHost: '127.0.0.1',
    connectHost: 'localhost',
    port: number,
    pid: number,
    processName,
    protocol: 'http',
    kind: 'workspace',
    owner,
    ...(advertised ? { advertisedUrl: advertised.url, advertisedPtyId: advertised.ptyId } : {})
  }
}

// Metro and Vite printed their URLs; the agent CLI and debugger helper listeners did not.
const ports: WorkspacePort[] = [
  port(8082, 'node', { url: 'http://localhost:8082', ptyId: 'pty-metro' }),
  port(5173, 'node', { url: 'http://localhost:5173', ptyId: 'pty-vite' }),
  port(51664, '2.1.333'),
  port(56506, 'node')
]

export const terminalServers = defineFixture({
  width: 300,
  render: () => (
    <div className="bg-worktree-sidebar p-2">
      <WorktreeCardPortRows worktreeId="wt-1" ports={ports} />
    </div>
  )
})
