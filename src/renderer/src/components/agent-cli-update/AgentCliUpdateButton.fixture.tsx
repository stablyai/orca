import { defineFixture } from '../../component-fixtures/component-fixture'
import type { AgentCliUpdateRun } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type {
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '../../../../shared/agent-launch/installation/agent-cli-update'
import { AgentCliUpdateButton } from './AgentCliUpdateButton'

const claude = {
  agent: 'claude',
  installedVersion: '2.1.250',
  latestVersion: '2.1.327',
  command: 'claude update',
  runnable: true
} as const

function button(update: AgentCliUpdate, run: AgentCliUpdateRun | null = null) {
  const runs = run ? { [update.agent]: run } : {}
  return defineFixture({
    width: 240,
    store: {
      agentCliUpdates: new Map([['', { updates: [update], runs }]])
    },
    render: () => (
      <div className="flex justify-end p-3">
        <AgentCliUpdateButton detectionTarget={{ kind: 'local' }} agent={update.agent} />
      </div>
    )
  })
}

function manual(
  agent: AgentCliUpdateAgent,
  patch: Pick<AgentCliUpdate, 'command' | 'message'>
): AgentCliUpdate {
  return { agent, installedVersion: '1.2.0', latestVersion: '1.3.0', runnable: false, ...patch }
}

export const idle = button(claude)
export const updating = button(claude, { phase: 'running' })
export const failed = button(claude, {
  phase: 'failed',
  output: 'error',
  command: 'claude update',
  finishedAt: Date.UTC(2026, 10, 18, 18, 42)
})
export const manualCommand = button(manual('devin', { command: 'brew upgrade devin' }))
export const manualUrl = button(manual('hermes', { command: 'https://hermes.acme/update' }))
const unwritableMessage = 'Quibo cannot update DeepSeek Harness: it was installed outside Homebrew.'
export const manualMessage = button(
  manual('dsh', { command: unwritableMessage, message: unwritableMessage })
)
