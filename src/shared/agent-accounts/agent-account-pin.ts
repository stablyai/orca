/** Agents a project or workspace can pin to one of their saved accounts. */
export const REPO_AGENT_ACCOUNT_FIELDS = ['claudeAccountId', 'codexAccountId'] as const

export type RepoAgentAccountField = (typeof REPO_AGENT_ACCOUNT_FIELDS)[number]

export type AgentAccountPinAgent = 'claude' | 'codex'

/** Product names, not translated. */
export const AGENT_ACCOUNT_PIN_LABELS: Record<AgentAccountPinAgent, string> = {
  claude: 'Claude',
  codex: 'Codex'
}

export type AgentAccountPins = Partial<Record<RepoAgentAccountField, string>>

export function agentAccountPinField(agent: AgentAccountPinAgent): RepoAgentAccountField {
  return agent === 'claude' ? 'claudeAccountId' : 'codexAccountId'
}

export const AGENT_ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/

/** A pin to the host's own login, whatever account the selector is on; empty means follow. */
export const SYSTEM_DEFAULT_ACCOUNT_PIN = 'system-default'

/** Undefined leaves the pin, null clears it; an id names a folder, so anything malformed is
 *  dropped rather than saved. */
export function normalizeRepoAgentAccountId(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return value
  }
  return typeof value === 'string' && AGENT_ACCOUNT_ID_PATTERN.test(value) ? value : undefined
}

export type AgentAccountPin = { accountId: string; source: 'workspace' | 'project' }

/** A workspace's own account wins over its project's; either may name an account since removed,
 *  so callers still check it is saved. */
export function resolveAgentAccountPin(
  agent: AgentAccountPinAgent,
  workspace: AgentAccountPins | null | undefined,
  project: AgentAccountPins | null | undefined
): AgentAccountPin | null {
  const field = agentAccountPinField(agent)
  const own = workspace?.[field]
  if (own) {
    return { accountId: own, source: 'workspace' }
  }
  const inherited = project?.[field]
  return inherited ? { accountId: inherited, source: 'project' } : null
}

/** Copies only the pins that are set, so a record without one keeps its shape. */
export function pickAgentAccountPins(
  source: AgentAccountPinUpdates | null | undefined
): AgentAccountPins {
  const pins: AgentAccountPins = {}
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    const value = source?.[field]
    if (value) {
      pins[field] = value
    }
  }
  return pins
}

/** The pins a draft changed; an own undefined key clears one, so the record inherits the project's again. */
export function changedAgentAccountPins(
  initial: AgentAccountPins,
  draft: AgentAccountPins
): AgentAccountPins {
  return Object.fromEntries(
    REPO_AGENT_ACCOUNT_FIELDS.filter((field) => draft[field] !== initial[field]).map((field) => [
      field,
      draft[field]
    ])
  )
}

/** Applies pin updates to a record: null clears, undefined leaves, an id sets. */
export function withAgentAccountPins<T extends AgentAccountPins>(
  record: T,
  updates: Partial<Record<RepoAgentAccountField, string | null | undefined>>
): T {
  let next = record
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    const value = updates[field]
    if (value !== undefined) {
      next = { ...next, [field]: value ?? undefined }
    }
  }
  return next
}

/** What a launch's account lane carries so each agent's router can find its workspace's pin. */
export type AccountPinTarget = { worktreeId?: string }

/** A pin write: an id sets it, null clears it, absent leaves it. */
export type AgentAccountPinUpdates = Partial<Record<RepoAgentAccountField, string | null>>

/** Renderer writes clear a pin with an own `undefined`; JSON drops those, so RPC sends null. */
export function encodeAgentAccountPinClearsForRpc<T extends object>(updates: T): T {
  let encoded = updates
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    if (Object.hasOwn(updates, field) && Reflect.get(updates, field) === undefined) {
      encoded = { ...encoded, [field]: null }
    }
  }
  return encoded
}

export function hasAgentAccountPinUpdate(updates: object): boolean {
  return REPO_AGENT_ACCOUNT_FIELDS.some((field) => Object.hasOwn(updates, field))
}

/** Normalizes the pin keys a write carries in place: a malformed id is dropped, null still clears. */
export function normalizeAgentAccountPinUpdates(updates: AgentAccountPinUpdates): void {
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    if (field in updates) {
      const id = normalizeRepoAgentAccountId(updates[field])
      if (id === undefined) {
        delete updates[field]
      } else {
        updates[field] = id
      }
    }
  }
}

/** Saves a write's pins on a record in place: a present null or undefined clears, a valid id
 *  sets, and a malformed one leaves the saved pin. */
export function assignAgentAccountPins(record: AgentAccountPins, updates: object): void {
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    if (!Object.hasOwn(updates, field)) {
      continue
    }
    const value: unknown = Reflect.get(updates, field)
    const pin = normalizeRepoAgentAccountId(value)
    if (value === undefined || value === null) {
      delete record[field]
    } else if (pin) {
      record[field] = pin
    }
  }
}

/** Takes a write's pin clears in place: null clears the record's pin, and null or undefined is
 *  dropped from the write so it leaves the record alone. */
export function takeAgentAccountPinClears(
  record: AgentAccountPins,
  updates: AgentAccountPinUpdates
): void {
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    if (field in updates && updates[field] == null) {
      if (updates[field] === null) {
        delete record[field]
      }
      delete updates[field]
    }
  }
}

/** True when a host answered a pin write without saving it: an older host, or no row at all. */
export function agentAccountPinsDropped(
  sent: AgentAccountPinUpdates,
  saved: AgentAccountPins | null | undefined
): boolean {
  return REPO_AGENT_ACCOUNT_FIELDS.some(
    (field) => sent[field] !== undefined && (!saved || (saved[field] ?? null) !== sent[field])
  )
}

/** A write type whose pin fields also take null, which clears them. */
export type WithAgentAccountPinUpdates<T> = Omit<T, RepoAgentAccountField> & AgentAccountPinUpdates
