import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isWithheldCommand } from './acp-prompt-content'
import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

export function guidanceText(
  body: AgentJournalMessageItem,
  withheld: readonly string[]
): string | null {
  if (
    body.role !== 'user' ||
    body.origin ||
    body.sentAs ||
    body.skills?.length ||
    body.quoted?.length ||
    body.from ||
    body.command ||
    isWithheldCommand(body, withheld)
  ) {
    return null
  }
  const parts: string[] = []
  for (const block of body.blocks) {
    if (block.type !== 'text') {
      return null
    }
    parts.push(block.text)
  }
  const raw = parts.join('\n')
  // oxlint-disable-next-line no-control-regex -- Match Python strip plus BOM before the slash guard.
  const space = /[\p{White_Space}\u0085\u001c-\u001f\ufeff]/u
  let start = 0,
    end = raw.length
  while (start < end && space.test(raw.charAt(start))) {
    start++
  }
  while (end > start && space.test(raw.charAt(end - 1))) {
    end--
  }
  const text = raw.slice(start, end)
  return text && !text.startsWith('/') ? text : null
}

export function reserveAcpGuide(
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['reserveGuide']>>[0]
) {
  const session = sessions.get(input.sessionId)
  if (!isAcpReadySession(session)) {
    return
  }
  const ready = () =>
    session.fence === input.fence &&
    !session.ended &&
    !session.closeRequested &&
    session.prompts.size === 0 &&
    session.options.textGuidance &&
    sessions.get(input.sessionId) === session
  if (!ready()) {
    return
  }
  const text = guidanceText(input.body, session.spec.dialect.withheldCommands ?? [])
  if (!text) {
    return
  }
  return session.turns.reserveGuide(
    input.clientMessageId,
    text,
    input.turnId,
    input.revision,
    session.acquisitionGeneration,
    ready
  )
}
