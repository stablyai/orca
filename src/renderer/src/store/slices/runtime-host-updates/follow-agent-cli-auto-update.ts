import type { AgentCliAutoUpdateState } from '../../../../../shared/updater/agent-cli-update-mode'
import type { AgentCliUpdateRunResult } from '../../../../../shared/agent-launch/installation/agent-cli-update'

type AutoAgent = AgentCliAutoUpdateState['agent']

export function createAgentCliAutoUpdateFollower(
  write: (key: string, agent: AutoAgent, run: { phase: 'running' }) => void,
  settle: (key: string, agent: AutoAgent, result: AgentCliUpdateRunResult | null) => void
) {
  let subscribers = 0
  let running: AutoAgent | undefined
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
    const previous = running
    running = status === 'running' ? agent : undefined
    if (status === 'running') {
      write('', agent, { phase: 'running' })
    } else if (status === 'idle') {
      if (previous) {
        settle('', previous, null)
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
      const refresh = () => {
        const snapshot = ++revision
        void bridge
          .getState()
          .catch(() => null)
          .then((state) => {
            if (snapshot === revision && state && (running || state.status === 'running')) {
              apply(state)
            }
          })
      }
      const stopChanges = bridge.onChanged(apply)
      const stopReady = window.api.agentStatus.onBackendReady?.(refresh)
      unsubscribe = () => {
        stopChanges()
        stopReady?.()
      }
      refresh()
    }
    return () => {
      subscribers--
      detachIfIdle()
    }
  }
}
