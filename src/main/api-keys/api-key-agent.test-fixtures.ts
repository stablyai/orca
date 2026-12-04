// Shared by the API key agent and gateway tests: four keys, one per access rule, and fake deps.
import { vi } from 'vitest'
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import { untranslated, type AgentSecretDecision } from '../agent-secrets/agent-secret-caller'
import type { ApiKeyAgentCaller, ApiKeyAgentDeps } from './api-key-agent'

export const VALUES: Record<string, string> = {
  ask: 'sk-ask-value-0001',
  never: 'sk-never-value-0002',
  allow: 'sk-allow-value-0003',
  noenv: 'sk-noenv-value-0004'
}

export function entry(id: string, fields: Partial<ApiKeyEntry> = {}): ApiKeyEntry {
  return {
    id,
    name: id.toUpperCase(),
    service: 'Svc',
    allowedHosts: ['api.svc.test'],
    attach: { kind: 'header', header: 'X-Api-Key' },
    envAllowed: true,
    allowedMethods: ['GET', 'HEAD', 'POST'],
    dailyLimit: 100,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    usage: null,
    ...fields
  }
}

export const ENTRIES: ApiKeyEntry[] = [
  entry('ask'),
  entry('never', { agentAccess: { mode: 'never' } }),
  entry('allow', {
    agentAccess: { mode: 'allow', callers: [{ kind: 'bot', botId: 'bot-1' }] }
  }),
  entry('noenv', {
    envAllowed: false,
    agentAccess: { mode: 'allow', callers: [{ kind: 'bot', botId: 'bot-1' }] }
  })
]

export function setup(
  decision: AgentSecretDecision = { allowed: true, via: 'touch-id' },
  entries: () => ApiKeyEntry[] = () => ENTRIES
) {
  const audit: ApiKeyAuditRecord[] = []
  // False once the test breaks the record: a line then never reaches it.
  let writable = true
  const remembered: string[] = []
  const decide = vi.fn<ApiKeyAgentDeps['decide']>(async () => decision)
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok', { status: 200 }))
  const touched: string[] = []
  const counted: string[] = []
  const deps: ApiKeyAgentDeps = {
    store: {
      list: async () => ({ ok: true, value: entries() }),
      valueWithEntry: async (id) => {
        const current = entries().find((candidate) => candidate.id === id)
        return current
          ? { ok: true, value: { entry: current, value: VALUES[id] } }
          : { ok: false, reason: 'not-found' }
      },
      touch: async (id) => void touched.push(id),
      countUse: async (id, limit) => {
        const today = counted.filter((one) => one === id).length
        // As the store does, the limit is the key's as stored when the use is counted.
        const cap =
          limit === 'within-limit'
            ? (entries().find((candidate) => candidate.id === id)?.dailyLimit ?? null)
            : null
        if (cap !== null && today >= cap) {
          return { ok: false, reason: 'over-limit', count: today, limit: cap }
        }
        counted.push(id)
        return { ok: true, count: today + 1 }
      }
    },
    audit: {
      append: async (record) => {
        if (writable) {
          audit.push(record)
        }
        return writable
      }
    },
    decide,
    translate: untranslated,
    fetch,
    now: () => 42,
    allowLoopbackHttp: false,
    rememberSecret: (value) => void remembered.push(value)
  }
  const breakAudit = (): void => {
    writable = false
  }
  return { deps, audit, breakAudit, decide, fetch, remembered, touched, counted }
}

export const terminalAgent: ApiKeyAgentCaller = {
  rpc: { kind: 'local-cli' },
  agentSessionId: 'session-1',
  bot: { kind: 'owner' },
  pairedDeviceId: undefined
}
export const bot = (botId: string): ApiKeyAgentCaller => ({
  ...terminalAgent,
  bot: { kind: 'bot', botId, name: botId }
})
