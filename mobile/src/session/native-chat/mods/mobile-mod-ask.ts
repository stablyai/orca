import type {
  AgentSessionModAsk,
  AgentSessionModAskAnswer
} from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'

export type MobileModDraft = { read: () => string; write: (text: string) => void }

/** Does what a mod asked of this phone. `pressed` is false when no button pressed here led to it:
 *  such a fill never replaces words already typed. The phone's box reports no cursor, so `insert`
 *  goes at the end. */
export async function answerMobileModAsk(
  ask: AgentSessionModAsk,
  draft: MobileModDraft | null,
  copy: (text: string) => Promise<void>,
  pressed: boolean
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
  if (!pressed && ask.mode === 'replace' && text.trim() !== '') {
    return { done: false }
  }
  draft.write(ask.mode === 'replace' ? ask.text : text + ask.text)
  return { done: true }
}
