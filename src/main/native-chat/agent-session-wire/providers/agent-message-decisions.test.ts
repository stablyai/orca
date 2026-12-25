// Re-record an agent's census fixture when its pinned SDK or CLI version changes (e.g.
// @anthropic-ai/claude-agent-sdk in package.json, Codex app-server, Antigravity CLI, DSH, or
// OpenCode 1/2): run `node src/main/native-chat/agent-session-wire/providers/__fixtures__/record-agent-session-census.mjs`
// against a throwaway workspace, scrub any account/path data, and update the matching decision list.

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

type ProtocolFamily = 'claude' | 'codex' | 'acp'

type AgentCensusSpec = {
  agent: string
  protocol: ProtocolFamily
  decisionFile: string
  recordings: readonly string[]
}

type AgentDecisionFile = {
  agent: string
  recordedWith: string
  common: Record<string, string>
  decisions: Record<string, string>
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..')
const DECISION_DIR =
  'src/main/native-chat/agent-session-wire/providers/__fixtures__/agent-message-decisions'

const AGENT_SPECS: readonly AgentCensusSpec[] = [
  {
    agent: 'claude',
    protocol: 'claude',
    decisionFile: `${DECISION_DIR}/claude.json`,
    recordings: [
      'src/main/claude/__fixtures__/claude-hook-outcomes.jsonl',
      'src/main/claude/__fixtures__/claude-session-census.jsonl'
    ]
  },
  {
    agent: 'codex',
    protocol: 'codex',
    decisionFile: `${DECISION_DIR}/codex.json`,
    recordings: [
      'src/main/codex/__fixtures__/codex-hook-outcomes.jsonl',
      'src/main/codex/__fixtures__/codex-app-server-goal-lifecycle.jsonl',
      'src/main/codex/__fixtures__/codex-session-census.jsonl'
    ]
  },
  {
    agent: 'antigravity',
    protocol: 'acp',
    decisionFile: `${DECISION_DIR}/antigravity.json`,
    recordings: [
      'src/main/acp/fixtures/antigravity-v1.5.9-empty-output-retries.jsonl',
      'src/main/acp/fixtures/antigravity-session-census.jsonl'
    ]
  },
  {
    agent: 'dsh',
    protocol: 'acp',
    decisionFile: `${DECISION_DIR}/dsh.json`,
    recordings: ['src/main/acp/fixtures/dsh-session-census.jsonl']
  },
  {
    agent: 'opencode-v1',
    protocol: 'acp',
    decisionFile: `${DECISION_DIR}/opencode-v1.json`,
    recordings: [
      'src/main/acp/fixtures/opencode-v1-deny.jsonl',
      'src/main/acp/fixtures/opencode-v1-provider-error.jsonl',
      'src/main/acp/fixtures/opencode-v1-session-census.jsonl',
      'src/main/acp/fixtures/opencode-v1-stray-write.jsonl',
      'src/main/acp/fixtures/opencode-v1-subagent-hang.jsonl',
      'src/main/acp/fixtures/opencode-v1-tool.jsonl'
    ]
  },
  {
    agent: 'opencode-v2',
    protocol: 'acp',
    decisionFile: `${DECISION_DIR}/opencode-v2.json`,
    recordings: [
      'src/main/acp/fixtures/opencode-v2-deny.jsonl',
      'src/main/acp/fixtures/opencode-v2-reopen.jsonl',
      'src/main/acp/fixtures/opencode-v2-session-census.jsonl',
      'src/main/acp/fixtures/opencode-v2-stop.jsonl',
      'src/main/acp/fixtures/opencode-v2-subagent-background.jsonl',
      'src/main/acp/fixtures/opencode-v2-subagent-close.jsonl',
      'src/main/acp/fixtures/opencode-v2-subagent-foreground.jsonl',
      'src/main/acp/fixtures/opencode-v2-subagent-rerun.jsonl',
      'src/main/acp/fixtures/opencode-v2-subagent-stop.jsonl',
      'src/main/acp/fixtures/opencode-v2-tool.jsonl'
    ]
  }
]

const VALID_DECISION_RE = /^(?:shown|used|(?:ignored|gap): \S.*)$/

function collectFields(
  obj: Record<string, unknown>,
  options: {
    expandKeys?: readonly string[]
    expandArrayKeys?: readonly string[]
    skipKeys?: readonly string[]
  } = {}
): Set<string> {
  const expandKeys = new Set(options.expandKeys ?? [])
  const expandArrayKeys = new Set(options.expandArrayKeys ?? [])
  const skipKeys = new Set(options.skipKeys ?? [])
  const fields = new Set<string>()
  for (const [key, value] of Object.entries(obj)) {
    if (skipKeys.has(key)) {
      continue
    }
    if (expandKeys.has(key) && isPlainRecord(value)) {
      const entries = Object.entries(value)
      if (entries.length === 0) {
        continue
      }
      for (const [subKey, subValue] of entries) {
        if (key === '_meta' && isPlainRecord(subValue) && Object.keys(subValue).length > 0) {
          for (const [metaKey, metaValue] of Object.entries(subValue)) {
            if (metaKey === 'error' && isPlainRecord(metaValue)) {
              for (const errKey of Object.keys(metaValue)) {
                fields.add(`${key}.${subKey}.${metaKey}.${errKey}`)
              }
            } else {
              fields.add(`${key}.${subKey}.${metaKey}`)
            }
          }
        } else {
          fields.add(`${key}.${subKey}`)
        }
      }
    } else if (expandArrayKeys.has(key) && Array.isArray(value)) {
      const dicts = value.filter(isPlainRecord)
      if (dicts.length > 0) {
        for (const entry of dicts) {
          for (const subKey of Object.keys(entry)) {
            fields.add(`${key}[].${subKey}`)
          }
        }
      } else if (value.length > 0) {
        fields.add(key)
      }
    } else {
      fields.add(key)
    }
  }
  return fields
}

function addObservation(
  observed: Map<string, Set<string>>,
  kind: string,
  fields: Iterable<string>
): void {
  let set = observed.get(kind)
  if (!set) {
    set = new Set<string>()
    observed.set(kind, set)
  }
  for (const field of fields) {
    set.add(field)
  }
}

function observeClaudeLine(
  record: Record<string, unknown>,
  observed: Map<string, Set<string>>
): void {
  const raw = record.message ?? record.frame ?? record
  if (!isPlainRecord(raw) || typeof raw.type !== 'string') {
    return
  }
  const event = raw.type === 'stream_event' && isPlainRecord(raw.event) ? raw.event : undefined
  const kind =
    event && typeof event.type === 'string'
      ? `stream_event:${event.type}`
      : typeof raw.subtype === 'string'
        ? `${raw.type}:${raw.subtype}`
        : raw.type
  const expandKeys =
    kind === 'system:task_progress' || kind === 'system:task_notification'
      ? ['usage']
      : kind === 'system:informational'
        ? ['prompt_submit_outcome']
        : []
  addObservation(
    observed,
    kind,
    collectFields(raw, {
      expandKeys,
      expandArrayKeys: ['mcp_servers'],
      skipKeys: ['type', 'subtype']
    })
  )
}

function observeCodexLine(
  record: Record<string, unknown>,
  observed: Map<string, Set<string>>
): void {
  if (record.direction === 'out') {
    return
  }
  const raw = record.message ?? record.frame ?? record
  if (!isPlainRecord(raw) || typeof raw.method !== 'string') {
    return
  }
  const params = isPlainRecord(raw.params) ? raw.params : {}
  if ('id' in raw) {
    addObservation(
      observed,
      `request:${raw.method}`,
      collectFields(params, { expandArrayKeys: ['availableDecisions', 'questions'] })
    )
    return
  }
  if (
    (raw.method === 'item/started' || raw.method === 'item/completed') &&
    isPlainRecord(params.item)
  ) {
    const envFields = collectFields(params, { skipKeys: ['item'] })
    envFields.add('item')
    addObservation(observed, `notification:${raw.method}`, envFields)
    const itemType = typeof params.item.type === 'string' ? params.item.type : 'unknown'
    addObservation(observed, `item:${itemType}`, collectFields(params.item, { skipKeys: ['type'] }))
    return
  }
  addObservation(
    observed,
    `notification:${raw.method}`,
    collectFields(params, {
      expandKeys: [
        'thread',
        'turn',
        'threadSettings',
        'error',
        'rateLimits',
        'tokenUsage',
        'run',
        'readState'
      ]
    })
  )
}

function observeAcpLine(
  record: Record<string, unknown>,
  outMethods: Map<string, string>,
  observed: Map<string, Set<string>>
): void {
  const direction = record.direction
  const raw = record.message
  if (!isPlainRecord(raw)) {
    return
  }
  const idKey = raw.id !== undefined && raw.id !== null ? String(raw.id) : undefined
  if (direction === 'out') {
    if (idKey !== undefined && typeof raw.method === 'string') {
      outMethods.set(idKey, raw.method)
    }
    return
  }
  if (direction !== 'in') {
    return
  }
  if (typeof raw.method === 'string') {
    const params = isPlainRecord(raw.params) ? raw.params : {}
    if (idKey !== undefined) {
      addObservation(
        observed,
        `request:${raw.method}`,
        collectFields(params, { expandKeys: ['toolCall'] })
      )
      return
    }
    if (raw.method === 'session/update' && isPlainRecord(params.update)) {
      const update = params.update
      const kind = `update:${typeof update.sessionUpdate === 'string' ? update.sessionUpdate : 'unknown'}`
      const fields = collectFields(params, { skipKeys: ['update'] })
      for (const field of collectFields(update, {
        expandKeys: ['_meta'],
        skipKeys: ['sessionUpdate']
      })) {
        fields.add(`update.${field}`)
      }
      addObservation(observed, kind, fields)
      return
    }
    if (raw.method === 'opencode/session/child_update' && isPlainRecord(params.update)) {
      const outer = collectFields(params, { expandKeys: ['error'], skipKeys: ['update'] })
      outer.add('update')
      addObservation(observed, `notification:${raw.method}`, outer)
      const update = params.update
      const kind = `update:${typeof update.sessionUpdate === 'string' ? update.sessionUpdate : 'unknown'}`
      const inner = new Set<string>()
      for (const field of collectFields(update, {
        expandKeys: ['_meta'],
        skipKeys: ['sessionUpdate']
      })) {
        inner.add(`update.${field}`)
      }
      addObservation(observed, kind, inner)
      return
    }
    addObservation(
      observed,
      `notification:${raw.method}`,
      collectFields(params, { expandKeys: ['error'] })
    )
    return
  }
  if (idKey !== undefined && 'result' in raw) {
    const method = outMethods.get(idKey) ?? 'unknown'
    const body = isPlainRecord(raw.result) ? raw.result : {}
    addObservation(observed, `result:${method}`, collectFields(body))
    return
  }
  if (idKey !== undefined && isPlainRecord(raw.error)) {
    const method = outMethods.get(idKey) ?? 'unknown'
    addObservation(observed, `error:${method}`, collectFields(raw.error, { expandKeys: ['data'] }))
  }
}

async function readObserved(spec: AgentCensusSpec): Promise<Map<string, Set<string>>> {
  const observed = new Map<string, Set<string>>()
  for (const relPath of spec.recordings) {
    const text = await readFile(resolve(REPO_ROOT, relPath), 'utf8')
    const outMethods = new Map<string, string>()
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) {
        continue
      }
      const parsed: unknown = JSON.parse(line)
      if (!isPlainRecord(parsed)) {
        continue
      }
      if (spec.protocol === 'claude') {
        observeClaudeLine(parsed, observed)
      } else if (spec.protocol === 'codex') {
        observeCodexLine(parsed, observed)
      } else {
        observeAcpLine(parsed, outMethods, observed)
      }
    }
  }
  return observed
}

function parseStringMap(value: unknown, label: string): Record<string, string> {
  if (!isPlainRecord(value)) {
    throw new Error(`Expected ${label} to be an object`)
  }
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new Error(`Expected ${label}.${key} to be a string`)
    }
    out[key] = entry
  }
  return out
}

async function readDecisionFile(relPath: string): Promise<AgentDecisionFile> {
  const parsed: unknown = JSON.parse(await readFile(resolve(REPO_ROOT, relPath), 'utf8'))
  if (
    !isPlainRecord(parsed) ||
    typeof parsed.agent !== 'string' ||
    typeof parsed.recordedWith !== 'string'
  ) {
    throw new Error(`Invalid decision file header in ${relPath}`)
  }
  return {
    agent: parsed.agent,
    recordedWith: parsed.recordedWith,
    common: parseStringMap(parsed.common, `${relPath}:common`),
    decisions: parseStringMap(parsed.decisions, `${relPath}:decisions`)
  }
}

describe('agent message decisions', () => {
  for (const spec of AGENT_SPECS) {
    it(`decides every recorded message kind and field for ${spec.agent}`, async () => {
      const observed = await readObserved(spec)
      const listed = await readDecisionFile(spec.decisionFile)

      expect(listed.agent).toBe(spec.agent)

      const invalid: string[] = []
      for (const [key, value] of [
        ...Object.entries(listed.common),
        ...Object.entries(listed.decisions)
      ]) {
        if (!VALID_DECISION_RE.test(value)) {
          invalid.push(`${key} = ${JSON.stringify(value)}`)
        }
      }

      const missing: string[] = []
      const seenKeys = new Set<string>()
      const seenCommon = new Set<string>()
      for (const [kind, fields] of [...observed.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (Object.hasOwn(listed.decisions, kind)) {
          seenKeys.add(kind)
        } else {
          missing.push(kind)
        }
        for (const field of [...fields].sort()) {
          const entryKey = `${kind} ${field}`
          if (Object.hasOwn(listed.decisions, entryKey)) {
            seenKeys.add(entryKey)
          } else if (Object.hasOwn(listed.common, field)) {
            seenCommon.add(field)
          } else {
            missing.push(entryKey)
          }
        }
      }

      const stale = [
        ...Object.keys(listed.common)
          .filter((field) => !seenCommon.has(field))
          .map((field) => `common:${field}`),
        ...Object.keys(listed.decisions).filter((key) => !seenKeys.has(key))
      ].sort()

      const problems = [
        ...(missing.length > 0
          ? [`Missing decisions (${missing.length}):\n  ${missing.join('\n  ')}`]
          : []),
        ...(stale.length > 0
          ? [`Stale decisions (${stale.length}):\n  ${stale.join('\n  ')}`]
          : []),
        ...(invalid.length > 0
          ? [`Invalid decisions (${invalid.length}):\n  ${invalid.join('\n  ')}`]
          : [])
      ]
      if (problems.length > 0) {
        throw new Error(
          `Update ${spec.decisionFile} to add a decision (shown, used, ignored: <reason>, or gap: <description>) for every new entry and remove any entry no recording sends.\n\n${problems.join('\n\n')}`
        )
      }
    })
  }
})
