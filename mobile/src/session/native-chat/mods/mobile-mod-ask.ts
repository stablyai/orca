import type {
  AgentSessionModAsk,
  AgentSessionModAskAnswer
} from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'

export type MobileModDraft = { read: () => string; write: (text: string) => void }

/** Does what a button pressed on this phone asked. The phone's box reports no cursor, so `insert`
 *  goes at the end. */
export async function answerMobileModAsk(
  ask: AgentSessionModAsk,
  draft: MobileModDraft | null,
  copy: (text: string) => Promise<void>
): Promise<AgentSessionModAskAnswer> {
  if (ask.kind === 'copy') {
    await copy(ask.text)
    return { done: true }
  }
  if (!draft) {
    return { done: false }
  }
  const text = draft.read()
  if (ask.kind === 'read') {
    return { done: true, text, cursor: text.length }
  }
  draft.write(ask.mode === 'replace' ? ask.text : text + ask.text)
  return { done: true }
}
