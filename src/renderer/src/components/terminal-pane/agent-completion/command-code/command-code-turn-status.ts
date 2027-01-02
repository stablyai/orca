import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { resolveLiveAgentStatusConnectionRouting } from '@/lib/agent-status/ownership/agent-status-connection-ownership'
import {
  hostOwnsCommandCodeStatus,
  rendererAgentStatusObservations
} from '@/lib/agent-status/evidence/renderer-agent-status-observations'
import { useAppStore } from '@/store/index'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  cancelCommandCodeDoneSettle,
  openCommandCodeDoneSettle,
  setCommandCodeDoneSettleExecutor
} from './command-code-done-settle'
import { canCommandCodeOutputOwnPane } from './command-code-output-ownership'

type CommandCodePane = {
  paneKey: string
  tabId: string
  paneId: number
  getOwnerAgent: () => AgentType | null | undefined
  /** Undefined once the pane may no longer write its status row. */
  resolveRouting: () => ReturnType<typeof resolveLiveAgentStatusConnectionRouting>
}

type CommandCodeTurnStatus = {
  onWorking: (prompt: string) => void
  onDone: (prompt: string) => void
  /** Stops this pane from completing the turn; a running settle stays for the pane's next owner. */
  release: () => void
}

/** Writes a pane's Command Code status row from its output, for shown and parked terminals alike. */
export function trackCommandCodeTurnStatus(pane: CommandCodePane): CommandCodeTurnStatus {
  const { paneKey, tabId, paneId } = pane

  const outputOwnsPane = (): boolean => {
    const state = useAppStore.getState()
    if (hostOwnsCommandCodeStatus(state.agentStatusByPaneKey.get(paneKey))) {
      return false
    }
    const foreground = state.paneForegroundAgentByPaneKey[paneKey]
    return canCommandCodeOutputOwnPane({
      foregroundAgent: foreground?.agent,
      shellForeground: foreground?.shellForeground,
      paneOwnerAgent: pane.getOwnerAgent()
    })
  }

  const completeTurn = (normalizedPrompt: string): void => {
    const routing = pane.resolveRouting()
    if (!routing) {
      return
    }
    const state = useAppStore.getState()
    const entry = state.agentStatusByPaneKey.get(paneKey)
    if (
      hostOwnsCommandCodeStatus(entry) ||
      entry?.agentType !== 'command-code' ||
      entry.state !== 'working'
    ) {
      return
    }
    const currentPrompt = entry.prompt.trim()
    if (currentPrompt && currentPrompt !== normalizedPrompt) {
      return
    }
    const title = readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, tabId, paneId)
    writeStatus(state, paneKey, 'done', currentPrompt || normalizedPrompt, title, routing)
  }

  return {
    onWorking: (prompt) => {
      if (!outputOwnsPane()) {
        return
      }
      cancelCommandCodeDoneSettle(paneKey)
      const routing = pane.resolveRouting()
      if (!routing) {
        return
      }
      const state = useAppStore.getState()
      const entry = state.agentStatusByPaneKey.get(paneKey)
      const title = readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, tabId, paneId)
      const normalizedPrompt = prompt.trim()
      if (
        entry?.agentType === 'command-code' &&
        entry.state === 'done' &&
        (!normalizedPrompt || normalizedPrompt === entry.prompt.trim())
      ) {
        return
      }
      const workingPrompt = entry?.state === 'working' ? entry.prompt : ''
      writeStatus(state, paneKey, 'working', normalizedPrompt || workingPrompt, title, routing)
    },
    onDone: (prompt) => {
      if (!outputOwnsPane()) {
        return
      }
      const normalizedPrompt = prompt.trim()
      if (!normalizedPrompt) {
        cancelCommandCodeDoneSettle(paneKey)
        return
      }
      // Command Code draws its composer during tool work too: complete only if no repaint follows.
      openCommandCodeDoneSettle(paneKey, normalizedPrompt)
    },
    release: setCommandCodeDoneSettleExecutor(paneKey, completeTurn)
  }
}

function writeStatus(
  store: ReturnType<typeof useAppStore.getState>,
  paneKey: string,
  state: 'working' | 'done',
  prompt: string,
  title: string | undefined,
  routing: NonNullable<ReturnType<CommandCodePane['resolveRouting']>>
): void {
  store.setAgentStatus(
    paneKey,
    {
      state,
      prompt,
      agentType: 'command-code',
      observation: rendererAgentStatusObservations.observe(paneKey, {
        origin: 'process',
        observedAt: Date.now(),
        kind: 'transition'
      })
    },
    title,
    undefined,
    routing
  )
}
