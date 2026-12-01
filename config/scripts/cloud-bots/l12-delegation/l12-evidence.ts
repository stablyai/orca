// Evidence for the L12 live runs (TRACKER L12): receipts, Sandbox Control GET snapshots and local rows,
// each redacted before it is kept. Nothing secret or personal reaches the evidence file: tokens and
// credentials in any string, the installation's consumer id, emails and home-directory paths.
import { createHash } from 'node:crypto'

export type L12Check = { name: string; ok: boolean; detail?: string }
export type L12Entry = { step: string; at: string; data: unknown }
export type L12RunEvidence = {
  run: string
  host: string
  ok: boolean
  checks: L12Check[]
  entries: L12Entry[]
  /** Attempts this run started: cleanup deletes only their branches. */
  attempts: string[]
  /** Branches a worker pushed to the scratch repository in this run, listed for the operator. */
  pushedBranches: string[]
  /** Local refs this run made for R3/R4 (a scratch branch and fake tracking ref), for cleanup. */
  scratchRefs: string[]
}

/** Keys whose values identify an installation or carry a credential; replaced by a short hash or dropped. */
const HASHED_KEYS = new Set(['consumer', 'installationId', 'installation_id'])
const DROPPED_KEYS = new Set([
  'authorization',
  'token',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'secret',
  'password',
  'cookie'
])

const STRING_RULES: [RegExp, string][] = [
  [/\b(?:gh[opusr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '<github-token>'],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '<anthropic-key>'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <token>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '<jwt>'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1<credentials>@'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
  [/\/(?:Users|home)\/[^/\s"']+/g, '/<home>'],
  [/\bcdc_[0-9a-f]{32}\b/g, '<consumer>']
]

function shortHash(text: string): string {
  return `h_${createHash('sha256').update(text).digest('hex').slice(0, 10)}`
}

export function redactString(text: string): string {
  return STRING_RULES.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text
  )
}

/** A deep copy with credentials removed; JSON held in strings (a row's `request`) is redacted inside too. */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || trimmed.startsWith('[{')) {
      try {
        return JSON.stringify(redact(JSON.parse(trimmed)))
      } catch {
        // Not JSON after all; redacted as text below.
      }
    }
    return redactString(value)
  }
  if (Array.isArray(value)) {
    return value.map(redact)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      if (DROPPED_KEYS.has(key)) {
        out[key] = '<dropped>'
      } else if (HASHED_KEYS.has(key) && typeof inner === 'string') {
        out[key] = shortHash(inner)
      } else {
        out[key] = redact(inner)
      }
    }
    return out
  }
  return value
}

export class L12Recorder {
  readonly evidence: L12RunEvidence

  constructor(
    run: string,
    host: string,
    private readonly now: () => number
  ) {
    this.evidence = {
      run,
      host,
      ok: true,
      checks: [],
      entries: [],
      attempts: [],
      pushedBranches: [],
      scratchRefs: []
    }
  }

  /** Called after every change, so an interrupted run still leaves its evidence (and refs) on disk. */
  onChange: (evidence: L12RunEvidence) => void = () => {}

  changed(): void {
    this.onChange(this.evidence)
  }

  record(step: string, data: unknown): void {
    this.evidence.entries.push({ step, at: new Date(this.now()).toISOString(), data: redact(data) })
    this.changed()
  }

  check(name: string, ok: boolean, detail?: unknown): boolean {
    const text = detail === undefined ? undefined : redactString(stringify(detail))
    this.evidence.checks.push({ name, ok, ...(text ? { detail: text } : {}) })
    if (!ok) {
      this.evidence.ok = false
    }
    this.changed()
    return ok
  }
}

function stringify(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}
