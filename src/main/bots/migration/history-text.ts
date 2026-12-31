import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'

// Imported tools and approvals are historical facts. They must never acquire live callbacks or handles.
export function historyBlock(block: NativeChatBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'tool-call':
      return [block.name, block.state].filter(Boolean).join(' · ')
    case 'tool-result':
      if (block.fullOutputItemId) {
        throw new Error('This chat contains a partial tool result.')
      }
      return block.output
    case 'image-ref':
      return block.alt ? `Image: ${block.alt}` : '[Image on original host]'
    case 'subagent-group':
      return block.agents.map((entry) => `${entry.label} · ${entry.state}`).join('\n')
    case 'subagent':
    case 'background-task':
      return `${block.label} · ${block.state}`
  }
}

export function historyNote(
  body: Exclude<AgentJournalItemBody, { kind: 'message' }>
): string | null {
  switch (body.kind) {
    case 'turn':
      return null
    case 'tool-call':
      if (body.output?.truncated) {
        throw new Error('This chat contains a truncated tool output.')
      }
      return [body.name, body.state, body.output?.head].filter(Boolean).join('\n')
    case 'diff':
      if (body.patch.truncated) {
        throw new Error('This chat contains a truncated patch.')
      }
      return body.patch.head
    case 'approval':
      return [body.title, body.description, body.resolution.state, body.resolution.feedback]
        .filter(Boolean)
        .join('\n')
    case 'question':
      return [body.question, body.resolution.state, body.resolution.selectedOptionId]
        .filter(Boolean)
        .join('\n')
    case 'status':
      return body.text
    case 'agent-start':
    case 'agent-handoff':
      return body.task
    case 'bot-item-note':
      return body.entries.map((entry) => `${entry.title} · ${entry.status}`).join('\n')
    case 'automation-saved':
    case 'wait-ended':
      return body.automation.name
    case 'tool-added':
      return body.tool.name
    case 'automation-run-not-started':
      return `Automation did not start: ${body.run.automation.name}`
  }
}
