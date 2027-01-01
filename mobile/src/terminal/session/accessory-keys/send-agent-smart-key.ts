import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import {
  hookRowAgentPhase,
  isTransientAuthBlockStatus
} from '#shared/agent-status/lifecycle/agent-transitions'
import {
  AGENT_SMART_KEY_STEP_MS,
  type AgentSmartKey,
  type AgentSmartKeySet
} from '#shared/terminal/input/agent-smart-keys'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import type { TerminalResumeState } from '../streaming/terminal-stream-resume'
import { resolveMobileTerminalTabAgentId } from '../../../session/tabs/mobile-terminal-tab-agent'
import {
  noteTerminalAgent,
  noteTerminalInFront,
  noteTerminalQuestion
} from '../../input-delivery/terminal-question'

// By then the agent has taken an answer, or asks the same thing still.
const ANSWER_LANDS_MS = 2_000

/** What the terminal's agent waits on a person for; the same command in a later wait is another question. */
export function terminalAgentAsk(tab: MobileSessionTab | null | undefined): string | null {
  const status = tab?.type === 'terminal' ? tab.agentStatus : null
  return status && hookRowAgentPhase(status) === 'needs-you' && !isTransientAuthBlockStatus(status)
    ? JSON.stringify([tab?.id, status.stateStartedAt, status.interactivePrompt])
    : null
}

/** Notes what the agent of the terminal in front asks, for all that is sent there. */
export function useNotedTerminalQuestion(
  tab: MobileSessionTab | null | undefined,
  behindChat: boolean,
  resume: TerminalResumeState
): void {
  const ask = terminalAgentAsk(tab)
  const { terminal, agentStatus } = tab?.type === 'terminal' ? tab : {}
  const prompt = ask === null ? undefined : agentStatus?.interactivePrompt
  const hasAgent = tab?.type === 'terminal' && resolveMobileTerminalTabAgentId(tab) !== null
  useLayoutEffect(() => {
    if (terminal) {
      noteTerminalAgent(terminal, hasAgent)
    }
  }, [terminal, hasAgent])
  useLayoutEffect(() => {
    if (!terminal) {
      return
    }
    noteTerminalQuestion(terminal, ask === null ? null : Infinity, prompt)
    if (ask === null) {
      return
    }
    // The frame that draws it, which on a slow phone is late.
    const frame = requestAnimationFrame(() =>
      noteTerminalQuestion(terminal, performance.now(), prompt)
    )
    return () => cancelAnimationFrame(frame)
  }, [terminal, ask, prompt])
  // Until it has caught up it shows what it did when it was left.
  const behind = useSyncExternalStore(
    resume.subscribe,
    () =>
      terminal != null &&
      (resume.isCatchingUp(terminal) || resume.firstOutputWait(terminal) !== null)
  )
  useLayoutEffect(() => {
    if (!terminal) {
      return
    }
    noteTerminalInFront(terminal, behindChat ? null : Infinity)
    if (behindChat || behind) {
      return
    }
    const frame = requestAnimationFrame(() => noteTerminalInFront(terminal, performance.now()))
    return () => cancelAnimationFrame(frame)
  }, [terminal, behindChat, behind])
}

/** Sends the agent's keys. One that answers goes only to the question it was pressed on, and once. */
export function useAgentSmartKeySend(
  controller: Pick<MobileSessionGroups, 'selection' | 'accessorySelection'>,
  latest: AgentSmartKeySet | null
): (key: AgentSmartKey) => void {
  const { activeSessionTab: tab } = controller.selection
  const answered = useRef<{ ask: string; at: number } | null>(null)
  return (key) => {
    // The row holds still under a finger while the agent moves on.
    if (!latest?.keys.some(({ id }) => id === key.id)) {
      return
    }
    const ask = terminalAgentAsk(tab)
    const prompt = ask && tab?.type === 'terminal' ? tab.agentStatus?.interactivePrompt : undefined
    // Several questions, or an arrow to an answer, take more than one key.
    if (ask === null || latest.state !== 'permission' || key.id === 'left' || key.id === 'right') {
      void sendAgentSmartKey(controller, key, prompt)
      return
    }
    const last = answered.current
    if (last?.ask === ask && performance.now() - last.at < ANSWER_LANDS_MS) {
      return
    }
    const answer = { ask, at: performance.now() }
    answered.current = answer
    void sendAgentSmartKey(controller, key, prompt).then((sent) => {
      if (!sent && answered.current === answer) {
        answered.current = null
      }
    })
  }
}

/**
 * Sends an agent key's writes, paced. Later writes belong to the same press, so a scroll after
 * release mustn't drop them; a tab switch does.
 */
async function sendAgentSmartKey(
  controller: Pick<MobileSessionGroups, 'selection' | 'accessorySelection'>,
  key: AgentSmartKey,
  requireInteractivePrompt?: string
): Promise<boolean> {
  const handle = controller.selection.activeHandleRef.current
  for (const [index, bytes] of key.writes.entries()) {
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, AGENT_SMART_KEY_STEP_MS))
    }
    if (controller.selection.activeHandleRef.current !== handle) {
      return false
    }
    const press = controller.accessorySelection.prepareAccessoryPress({
      bytes,
      requireInteractivePrompt
    })
    if (!(await press.tap())) {
      return false
    }
  }
  return true
}
