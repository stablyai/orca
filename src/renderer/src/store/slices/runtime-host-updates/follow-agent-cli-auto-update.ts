import type { AgentCliAutoUpdateState } from '../../../../../shared/updater/agent-cli-update-mode'
import type { AgentCliUpdateRunResult } from '../../../../../shared/agent-launch/installation/agent-cli-update'

export function followAgentCliAutoUpdate(
  write: (key: string, agent: 'claude', run: { phase: 'running' }) => void,
  settle: (key: string, agent: 'claude', result: AgentCliUpdateRunResult) => void
) {
  const bridge = window.api.agentCliAutoUpdate
  let pending = true
  let running = false
  let stopped = false
  const apply = (state: AgentCliAutoUpdateState) => {
    pending = false
    running = state.status === 'running'
    if (running) {
      write('', state.agent, { phase: 'running' })
    } else if (state.status !== 'idle') {
      settle(
        '',
        state.agent,
        state.status === 'failed' ? { ok: false, output: state.detail } : { ok: true }
      )
      if (stopped) {
        unsubscribe()
      }
    }
  }
  const unsubscribe = bridge.onChanged(apply)
  void bridge
    .getState()
    .then((state) => {
      if (pending && state.status === 'running') {
        apply(state)
      }
    })
    .catch(() => {})
  return () => {
    pending = false
    stopped = true
    if (!running) {
      unsubscribe()
    }
  }
}
