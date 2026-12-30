import type { AgentCliAutoUpdateState } from '../../../../../shared/updater/agent-cli-update-mode'
import type { AgentCliUpdateRunResult } from '../../../../../shared/agent-launch/installation/agent-cli-update'

type AutoAgent = AgentCliAutoUpdateState['agent']

export function createAgentCliAutoUpdateFollower(
  write: (key: string, agent: AutoAgent, run: { phase: 'running' }) => void,
  settle: (key: string, agent: AutoAgent, result: AgentCliUpdateRunResult | null) => void
) {
  let subscribers = 0
  let running = false
  let unsubscribe: (() => void) | undefined
  let revision = 0
  function detachIfIdle() {
    if (!subscribers && !running) {
      revision++
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
  const apply = (state: AgentCliAutoUpdateState) => {
    revision++
    const { agent, status } = state
    const wasRunning = running
    running = status === 'running'
    if (running) {
      write('', agent, { phase: 'running' })
    } else if (status === 'idle') {
      if (wasRunning) {
        settle('', agent, null)
      }
      detachIfIdle()
    } else {
      settle(
        '',
        agent,
        status === 'failed'
          ? { ok: false, output: state.detail, latestVersion: state.targetVersion }
          : { ok: true, version: state.version }
      )
      detachIfIdle()
    }
  }
  return () => {
    subscribers++
    if (!unsubscribe) {
      const bridge = window.api.agentCliAutoUpdate
      const snapshot = revision
      unsubscribe = bridge.onChanged(apply)
      const initial = bridge.getState().catch(() => null)
      void initial.then((state) => {
        if (snapshot === revision && state?.status === 'running') {
          apply(state)
        }
      })
    }
    return () => {
      subscribers--
      detachIfIdle()
    }
  }
}
