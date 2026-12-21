import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { readApprovalReport } from './worker-approval-report'

/** Keep the journal's exact mail for delivery receipts. Only the provider needs a shorter copy. */
export function workerApprovalPrompt(body: AgentJournalMessageItem): AgentJournalMessageItem {
  const mail = orchestrationMailNotice(body.from)
  const [block] = body.blocks
  if (!mail || body.blocks.length !== 1 || block?.type !== 'text') {
    return body
  }
  const { text } = block
  let start = 0
  let prompt = ''
  for (const { messageId, content } of mail.messages) {
    if (!messageId.startsWith('msg_stop_') || !content?.body || !content.payload) {
      continue
    }
    const [from, to] = content.payload
    if (content.body[0] < start || content.body[1] > from || to > text.length) {
      continue
    }
    const payload = text.slice(from, to)
    const approval = readApprovalReport({ id: messageId, payload })
    if (!approval?.summary.title) {
      continue
    }
    const { title } = approval.summary
    const prose = text.slice(...content.body)
    const quoted =
      approval.state === 'open'
        ? `: ${title} (requested by the worker's agent;`
        : ` of worker ${approval.worker.handle} (${title}).`
    if (!prose.includes(quoted)) {
      continue
    }
    const field = `"summary":{"title":${JSON.stringify(title)},`
    if (
      !payload.includes(field) ||
      payload.indexOf('"summary":') !== payload.lastIndexOf('"summary":')
    ) {
      continue
    }
    prompt += text.slice(start, from) + payload.replace(field, '"summary":{')
    start = to
  }
  return start ? { ...body, blocks: [{ ...block, text: prompt + text.slice(start) }] } : body
}
