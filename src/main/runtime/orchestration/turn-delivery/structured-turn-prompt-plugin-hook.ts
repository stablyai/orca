import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { PLUGIN_HOOK_SPECS } from '../../../../shared/plugins/events/plugin-hook-payloads'
import { TERMINAL_INPUT_MAX_BYTES } from '../../../../shared/terminal/input/terminal-input'
import { pluginHookWanted, runPluginHook } from '../../../plugins/hooks/plugin-hook-dispatch'

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location'>

// Why: a retried send reuses its operation id; asking plugins again could change its text, and the
// host refuses a replay whose fingerprint changed.
const decided = new Map<string, Promise<AgentJournalMessageItem>>()
const MAX_REMEMBERED_SENDS = 256

function textOf(body: AgentJournalMessageItem): string | null {
  const texts = body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  return texts.length > 0 ? texts.join('\n\n') : null
}

/** The body with its text blocks replaced by one block, where the first one was. */
function withText(body: AgentJournalMessageItem, text: string): AgentJournalMessageItem {
  const first = body.blocks.findIndex((block) => block.type === 'text')
  const blocks = body.blocks.flatMap((block, index): NativeChatBlock[] => {
    if (block.type !== 'text') {
      return [block]
    }
    return index === first ? [{ ...block, text }] : []
  })
  return { ...body, blocks }
}

async function decide(
  sessionId: string,
  record: ChatRecord,
  body: AgentJournalMessageItem,
  prompt: string
): Promise<AgentJournalMessageItem> {
  const workspaceId = record.location.workspaceId || null
  const result = await runPluginHook(
    'agent.prompt.before',
    PLUGIN_HOOK_SPECS['agent.prompt.before'].payload,
    {
      agent: record.provider.slice(0, 64),
      chatId: sessionId,
      workspaceId,
      prompt,
      inputKind: 'orchestration'
    }
  )
  return result.prompt === prompt ? body : withText(body, result.prompt)
}

/**
 * `agent.prompt.before` for a turn Orca sends into a chat (a connector message, mail, a task): the
 * body to send, with its text rewritten when a plugin changed it. Throws PluginHookDeniedError on a
 * deny. What a person types in an Orca chat is never hooked.
 */
export function structuredTurnPromptPluginHook(input: {
  sessionId: string
  operationId: string
  body: AgentJournalMessageItem
  personsMessage?: true
  readRecord: (sessionId: string) => ChatRecord | null
}): Promise<AgentJournalMessageItem> {
  const { body, sessionId } = input
  const key = `${sessionId}\n${input.operationId}`
  // Before the subscription check: a plugin disabled since the first try must not change a retry.
  const known = decided.get(key)
  if (known) {
    return known
  }
  // A connector's message (Slack, Linear, GitHub) is someone's text Orca relays, so it is hooked.
  const typedInOrca = input.personsMessage && body.origin !== 'connector'
  if (typedInOrca || body.role !== 'user' || !pluginHookWanted('agent.prompt.before')) {
    return Promise.resolve(body)
  }
  const prompt = textOf(body)
  const record = input.readRecord(sessionId)
  if (prompt === null || !record || Buffer.byteLength(prompt, 'utf8') > TERMINAL_INPUT_MAX_BYTES) {
    return Promise.resolve(body)
  }
  const next = decide(sessionId, record, body, prompt)
  if (decided.size >= MAX_REMEMBERED_SENDS) {
    decided.delete(decided.keys().next().value ?? '')
  }
  decided.set(key, next)
  return next
}
