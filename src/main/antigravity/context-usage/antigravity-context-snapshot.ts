import {
  boundContextCategories,
  MAX_CONTEXT_CATEGORIES,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsageChild
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import {
  firstProtobufNumber,
  firstProtobufString,
  nestedProtobufFields,
  readProtobufFields,
  type ProtobufFieldMap
} from './antigravity-protobuf-wire'
import type { AntigravityContextRead } from '../../foreign-sqlite-readers/antigravity-context-result'

const categoryIds = new Map([
  ['chat messages', 'messages'],
  ['system prompt', 'system_prompt'],
  ['tools', 'system_tools'],
  ['skills', 'skills'],
  ['rules', 'user_rules'],
  ['subagents', 'subagents'],
  ['plugins', 'plugins'],
  ['unspecified', 'other'],
  ['mcp tools', 'mcp_tools'],
  ['mcp instructions', 'mcp_instructions']
])

const messageTypes = new Map([
  ['USER_INPUT', { id: 'user_messages', name: 'User messages' }],
  ['PLANNER_RESPONSE', { id: 'assistant_messages', name: 'Assistant replies' }],
  ['SYSTEM_MESSAGE', { id: 'system_messages', name: 'System messages' }],
  ['CHECKPOINT', { id: 'checkpoints', name: 'Compaction checkpoints' }]
])

function count(fields: ProtobufFieldMap, key: number): number {
  const value = firstProtobufNumber(fields, key, Number.NaN)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid token count')
  }
  return value
}

function entries(fields: ProtobufFieldMap, key: number): ProtobufFieldMap[] {
  return (fields.get(key) ?? []).map((value) => {
    if (typeof value === 'number') {
      throw new Error('Invalid breakdown entry')
    }
    return readProtobufFields(value)
  })
}

function nameOf(fields: ProtobufFieldMap): string {
  const name = firstProtobufString(fields, 1).trim()
  if (!name) {
    throw new Error('Missing breakdown name')
  }
  return name
}

function messageChildren(
  children: AgentSessionContextUsageChild[]
): AgentSessionContextUsageChild[] {
  const totals = new Map<string, AgentSessionContextUsageChild>()
  for (const { name, tokens } of children) {
    const type = messageTypes.get(name.replace(/^\d+:\s*/, '')) ?? {
      id: 'other_steps',
      name: 'Other steps'
    }
    totals.set(type.id, { ...type, tokens: tokens + (totals.get(type.id)?.tokens ?? 0) })
  }
  return [...totals.values()]
}

function tokenSum(items: AgentSessionContextUsageChild[]): number {
  const sum = items.reduce((total, item) => total + item.tokens, 0)
  if (!Number.isSafeInteger(sum)) {
    throw new Error('Invalid token total')
  }
  return sum
}

// Allocate whole tokens first, then give the residual to the largest fractional shares.
function scale(items: AgentSessionContextUsageChild[], target: number): void {
  const sum = tokenSum(items)
  if (!sum) {
    return
  }
  let remaining = target
  const shares = items.map((item) => {
    const product = BigInt(item.tokens) * BigInt(target)
    item.tokens = Number(product / BigInt(sum))
    remaining -= item.tokens
    return { item, remainder: Number(product % BigInt(sum)) }
  })
  shares.sort((a, b) => b.remainder - a.remainder)
  for (const { item } of shares.slice(0, remaining)) {
    item.tokens += 1
  }
}

function breakdown(
  context: ProtobufFieldMap,
  used: number
): AgentSessionContextUsageCategory[] | null {
  if (!context.has(3)) {
    return null
  }
  const raw = entries(nestedProtobufFields(context, 3), 1)
  if (!raw.length) {
    if (typeof context.get(3)?.[0] === 'number') {
      throw new Error('Invalid context breakdown')
    }
    return null
  }
  const groups = raw.map((group) => {
    const name = nameOf(group)
    const id = categoryIds.get(name.toLowerCase())
    const children = entries(group, 5).map((child) => ({
      name: nameOf(child),
      tokens: count(child, 3)
    }))
    return {
      name,
      id,
      tokens: count(group, 4),
      children: id === 'messages' ? messageChildren(children) : children
    }
  })
  const expected = count(context, 1)
  const actual = tokenSum(groups)
  if (
    groups.length > MAX_CONTEXT_CATEGORIES ||
    !actual ||
    Math.abs(actual - expected) > expected * 0.02
  ) {
    throw new Error('Inconsistent context breakdown')
  }
  scale(groups, used)
  for (const group of groups) {
    scale(group.children, group.tokens)
  }
  return boundContextCategories(groups)
}

/** Decode the latest generation in the reader worker. No raw messages leave the worker. */
export function decodeAntigravityContextSnapshot(blob: Uint8Array): AntigravityContextRead {
  try {
    const chat = nestedProtobufFields(readProtobufFields(blob), 1)
    const usage = nestedProtobufFields(chat, 4)
    const input = count(usage, 2)
    // proto3 omits a zero cache counter. ACP's exact total must still corroborate it.
    const cacheRead = usage.has(5) ? count(usage, 5) : 0
    const total = input + cacheRead + count(usage, 3)
    const context = nestedProtobufFields(nestedProtobufFields(chat, 9), 10)
    const windowTokens = count(context, 4)
    const model = firstProtobufString(chat, 21).trim() || firstProtobufString(chat, 19).trim()
    if (!Number.isSafeInteger(total) || !windowTokens || !model) {
      return { status: 'drift' }
    }
    return {
      status: 'ok',
      total,
      input,
      cacheRead,
      model,
      windowTokens,
      groups: breakdown(context, input + cacheRead)
    }
  } catch {
    return { status: 'drift' }
  }
}
