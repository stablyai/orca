import { useCliInbox } from '@/components/agent-cli-update/cli-inbox'
import type { AppState } from '../../types'
import type { AgentCliAutoUpdateState } from '../../../../../shared/updater/agent-cli-update-mode'
import type { AgentCliUpdateRunResult } from '../../../../../shared/agent-launch/installation/agent-cli-update'

export function createAgentCliAutoUpdateFollower(
  write: (key: string, agent: 'claude', run: { phase: 'running' }) => void,
  settle: (key: string, agent: 'claude', result: AgentCliUpdateRunResult | null) => unknown,
  get: () => AppState
) {
  let stopWatching: (() => void) | undefined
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
    } else if (status === 'failed') {
      stopWatching?.()
      const delivered = ({ rows } = useCliInbox.getState()) => {
        const local = rows.find((r) => r.agent === agent && r.aliases.includes(''))
        return local?.outcome === 'failed' && local.requestId === state.requestId
      }
      const failure = settle('', agent, delivered() ? null : { ok: false, output: state.detail })
      if (failure && state.requestId) {
        stopWatching = useCliInbox.subscribe((snapshot) => {
          const same = get().agentCliUpdates.get('')?.runs[agent] === failure
          if (!same || delivered(snapshot)) {
            stopWatching?.()
            if (same) {
              settle('', agent, null)
            }
          }
        })
      }
      detachIfIdle()
    } else {
      settle('', agent, { ok: true })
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
