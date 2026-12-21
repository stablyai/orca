import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { PLUGIN_HOOK_SPECS } from '../../../../shared/plugins/events/plugin-hook-payloads'
import { TERMINAL_INPUT_MAX_BYTES } from '../../../../shared/terminal/input/terminal-input'
import { messageWords } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../../plugins/hooks/plugin-hook-dispatch'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { resolveAdmittedTargetSelection } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-target-selection'

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location' | 'stagedTargetSelection'>

// Why: a retried send reuses its operation id; asking plugins again could change its text, and the
// host refuses a replay whose fingerprint changed.
/** The body to send and, when plugins were asked, the agent they decided it for. */
type PromptDecision = { body: AgentJournalMessageItem; agent?: string }
const decided = new Map<string, Promise<PromptDecision>>()
/** The agent a cached refusal was decided for: a retry to another agent asks again. */
const deniedFor = new Map<string, string>()
const MAX_REMEMBERED_SENDS = 256

type QuotedSpans = NonNullable<AgentJournalMessageItem['quoted']>

/** The prompt as `messageWords`, which `quoted` spans index. */
function textOf(body: AgentJournalMessageItem): string | null {
  return body.blocks.some((block) => block.type === 'text') ? messageWords(body) : null
}

/** Each quoted part found, in order, in the rewrite; null when one was changed or dropped, or the
 *  rewrite holds a copy no span covers, since an unmarked copy reads as the sender's own request. */
export function remapQuotedSpans(
  original: string,
  rewritten: string,
  quoted: QuotedSpans
): QuotedSpans | null {
  const parts = quoted.map(([start, end]) => original.slice(start, end)).filter(Boolean)
  const spans: (readonly [number, number])[] = []
  let from = 0
  for (const part of parts) {
    const at = rewritten.indexOf(part, from)
    if (at === -1) {
      return null
    }
    spans.push([at, at + part.length])
    from = at + part.length
  }
  const covered = (at: number, length: number) =>
    spans.some(([start, end]) => start <= at && at + length <= end)
  for (const part of parts) {
    for (let at = rewritten.indexOf(part); at !== -1; at = rewritten.indexOf(part, at + 1)) {
      if (!covered(at, part.length)) {
        return null
      }
    }
  }
  return spans
}

/** The body with its text blocks replaced by one block, where the first one was. */
function withText(
  body: AgentJournalMessageItem,
  text: string,
  quoted: QuotedSpans | undefined
): AgentJournalMessageItem {
  const first = body.blocks.findIndex((block) => block.type === 'text')
  const blocks = body.blocks.flatMap((block, index): NativeChatBlock[] => {
    if (block.type !== 'text') {
      return [block]
    }
    return index === first ? [{ ...block, text }] : []
  })
  return { ...body, blocks, ...(quoted ? { quoted } : {}) }
}

/** Admission sends to the chat's staged agent when the send names none, so the plugin sees that one. */
function admitted(
  record: ChatRecord,
  targetSelection: StructuredAgentSessionTargetSelection | undefined
): ChatRecord {
  const agent = resolveAdmittedTargetSelection({ targetSelection }, record).targetSelection?.agent
  return agent ? { ...record, provider: agent } : record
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
  if (result.prompt === prompt) {
    return body
  }
  // Admission settles the earlier requests this message carries, so their text must reach the agent.
  if (body.carriedCards?.length) {
    throw new PluginHookDeniedError(
      'agent.prompt.before',
      'orca',
      'A plugin changed a message that carries earlier requests, so Orca could not be sure they reach the agent.'
    )
  }
  if (!body.quoted?.length) {
    return withText(body, result.prompt, undefined)
  }
  const quoted = remapQuotedSpans(prompt, result.prompt, body.quoted)
  if (!quoted) {
    throw new PluginHookDeniedError(
      'agent.prompt.before',
      'orca',
      'A plugin changed text this message quotes from someone else, so Orca could not keep it marked as quoted.'
    )
  }
  return withText(body, result.prompt, quoted)
}

/** The body as an earlier try sent it: its text is the one plugins chose then. */
function asSent(
  body: AgentJournalMessageItem,
  sent: AgentJournalMessageItem
): AgentJournalMessageItem {
  const texts = sent.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  return texts.length === 1 ? withText(body, texts[0], sent.quoted) : body
}

const sendKey = (sessionId: string, operationId: string) => `${sessionId}\n${operationId}`

function agentChanged(key: string, detail: string): PluginHookDeniedError {
  decided.delete(key)
  deniedFor.delete(key)
  return new PluginHookDeniedError('agent.prompt.before', 'orca', `The chat's agent ${detail}.`)
}

async function firstDecision(
  input: Parameters<typeof structuredTurnPromptDecision>[0],
  prompt: string
): Promise<PromptDecision> {
  const key = sendKey(input.sessionId, input.operationId)
  // The chat keeps what an earlier try sent, past this cache and across restarts.
  const sent = await input.readSent?.().catch(() => null)
  if (sent) {
    return { body: asSent(input.body, sent) }
  }
  for (let tries = 1; ; tries++) {
    const record = input.readRecord(input.sessionId)
    if (
      !record ||
      !pluginHookWanted('agent.prompt.before') ||
      Buffer.byteLength(prompt, 'utf8') > TERMINAL_INPUT_MAX_BYTES
    ) {
      return { body: input.body }
    }
    const target = admitted(record, input.targetSelection)
    const decision = await decide(input.sessionId, target, input.body, prompt).catch(
      (error: unknown) => {
        deniedFor.set(key, target.provider)
        throw error
      }
    )
    // The staged agent can change while plugins decide: ask again for the one admission will use.
    const now = input.readRecord(input.sessionId)
    if (!now || admitted(now, input.targetSelection).provider === target.provider) {
      return { body: decision, agent: target.provider }
    }
    if (tries === 3) {
      throw agentChanged(key, 'kept changing while plugins checked this message')
    }
  }
}

/** Run inside the send's admission: refuses it when the chat's agent changed after plugins decided,
 *  and forgets the decision so a retry asks again. */
export function checkPromptDecisionAgent(input: {
  sessionId: string
  operationId: string
  /** The agent plugins decided for, kept by the pending send itself. */
  agent: string | undefined
  targetSelection?: StructuredAgentSessionTargetSelection
  readRecord: (sessionId: string) => ChatRecord | null
}): void {
  const record = input.agent === undefined ? null : input.readRecord(input.sessionId)
  if (record && admitted(record, input.targetSelection).provider !== input.agent) {
    throw agentChanged(
      sendKey(input.sessionId, input.operationId),
      'changed after plugins checked this message'
    )
  }
}

/**
 * `agent.prompt.before` for a turn Orca sends into a chat (a connector message, mail, a task): the
 * body to send, with its text rewritten when a plugin changed it. Throws PluginHookDeniedError on a
 * deny. What a person types in an Orca chat, and a bot automation's prompt, are never hooked.
 */
export function structuredTurnPromptDecision(input: {
  sessionId: string
  operationId: string
  body: AgentJournalMessageItem
  personsMessage?: true
  /** The agent this send switches the chat to, when it names one. */
  targetSelection?: StructuredAgentSessionTargetSelection
  readRecord: (sessionId: string) => ChatRecord | null
  /** The message this operation already put in the chat, if an earlier try got that far. */
  readSent?: () => Promise<AgentJournalMessageItem | null>
}): Promise<PromptDecision> {
  const { body, sessionId } = input
  const key = sendKey(sessionId, input.operationId)
  // Before the subscription check: a plugin toggled since the first try must not change a retry.
  const known = decided.get(key)
  const denied = deniedFor.get(key)
  const record = known && denied !== undefined ? input.readRecord(sessionId) : null
  if (known && !(record && admitted(record, input.targetSelection).provider !== denied)) {
    return known
  }
  deniedFor.delete(key)
  // A connector's message (Slack, Linear, GitHub) is someone's text Orca relays, so it is hooked.
  const typedInOrca = input.personsMessage && body.origin !== 'connector'
  // A bot automation's prompt is its owner's own instructions, like what a person types.
  if (typedInOrca || body.origin === 'automation-run' || body.role !== 'user') {
    return Promise.resolve({ body })
  }
  const prompt = textOf(body)
  const next = prompt === null ? Promise.resolve({ body }) : firstDecision(input, prompt)
  if (decided.size >= MAX_REMEMBERED_SENDS) {
    const oldest = decided.keys().next().value ?? ''
    decided.delete(oldest)
    deniedFor.delete(oldest)
  }
  decided.set(key, next)
  return next
}

/** `structuredTurnPromptDecision`'s body alone. */
export async function structuredTurnPromptPluginHook(
  input: Parameters<typeof structuredTurnPromptDecision>[0]
): Promise<AgentJournalMessageItem> {
  return (await structuredTurnPromptDecision(input)).body
}
