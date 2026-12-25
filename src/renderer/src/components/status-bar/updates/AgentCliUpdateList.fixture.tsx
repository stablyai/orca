import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentCliUpdateAgent } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import { AgentCliUpdateList, type AgentCliUpdateRow } from './AgentCliUpdateList'

const row = (agent: AgentCliUpdateAgent, installed: string, latest: string): AgentCliUpdateRow => ({
  hostKey: '',
  agent,
  update: {
    agent,
    installedVersion: installed,
    latestVersion: latest,
    command: `${agent} update`,
    runnable: true
  },
  run: null
})

const failed = (offered: AgentCliUpdateRow): AgentCliUpdateRow => ({
  ...offered,
  run: { phase: 'failed', output: 'Error: the package manager stopped.', finishedAt: 1 }
})

const ignore = (): void => {}

export const failedRows = defineFixture({
  width: 360,
  render: () => (
    <div className="rounded-md border border-border bg-popover">
      <AgentCliUpdateList
        groups={[
          {
            hostKey: '',
            label: null,
            rows: [
              failed(row('omp', '19.5.1', '19.8.14')),
              failed(row('claude', '2.1.250', '2.1.327')),
              failed(row('cursor', '2026.11.22-1a2b3c4', '2026.12.20-5d6e7f8')),
              row('codex', '0.140.0', '0.170.0')
            ]
          }
        ]}
        onUpdate={ignore}
        onUpdateAll={ignore}
        onDismiss={ignore}
      />
    </div>
  )
})
