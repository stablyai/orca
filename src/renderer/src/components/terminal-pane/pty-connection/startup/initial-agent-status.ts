import { useAppStore } from '@/store'
import { resolveCompatibleAgentTypeForOwner } from '../../../../../../shared/agent-status/title/agent-title-owner'
import { rendererAgentStatusObservations } from '@/lib/agent-status/evidence/renderer-agent-status-observations'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function bindInitialAgentStatus(session: ConnectPanePtySession): void {
  session.applyInitialAgentStatus = (terminalTitle?: string): void => {
    // A pane main started may hold no startup of its own (a remount, a reload): main's facts stand in.
    const startup = session.paneStartup?.initialAgentStatus
      ? session.paneStartup
      : session.mainLaunchFacts
    const initialStatus = startup?.initialAgentStatus
    const routing = session.resolveCurrentAgentStatusRouting()
    if (!initialStatus || !routing || startup.resumeSource?.cancelled) {
      return
    }
    const statusPayload = {
      state: 'working' as const,
      prompt: initialStatus.prompt,
      agentType: resolveCompatibleAgentTypeForOwner(
        initialStatus.agent,
        session.getAuthoritativePaneAgent()
      ),
      observation: rendererAgentStatusObservations.observe(session.cacheKey, {
        origin: 'launch',
        observedAt: Date.now(),
        kind: 'transition'
      })
    }
    if (startup.launchConfig) {
      const launchToken = session.launchToken ?? startup.launchToken
      useAppStore
        .getState()
        .setAgentStatus(session.cacheKey, statusPayload, terminalTitle, undefined, routing, {
          launchConfig: startup.launchConfig,
          ...(launchToken ? { launchToken } : {})
        })
    } else {
      useAppStore
        .getState()
        .setAgentStatus(session.cacheKey, statusPayload, terminalTitle, undefined, routing)
    }
    if (startup.resumeSource) {
      session.savedStartupStatus = {
        source: startup.resumeSource,
        entry: useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)
      }
    }
  }
}
