import { z } from 'zod'
import { panelActionsSchema, PANEL_NAME_PATTERN, type PanelAction } from './actions'

/** The bin/panel contract: a hub panel is a script that answers these verbs. */
export const PANEL_VERBS = ['meta', 'rows', 'data', 'fetch', 'run'] as const
export type PanelVerb = (typeof PANEL_VERBS)[number]

export { PANEL_NAME_PATTERN }
export const DEFAULT_PANEL_POLL_SECONDS = 5
export const DEFAULT_PANEL_REFRESH_SECONDS = 60
const MIN_BACKGROUND_SECONDS = 15
const MAX_INTERVAL_SECONDS = 86_400

export const PANEL_MAX_ROWS = 500
export const PANEL_MAX_COLUMNS = 12
export const PANEL_MAX_CELL = 500
const MAX_SECTIONS = 40
const MAX_FIELDS = 100
const MAX_DEPTH = 4

export type PanelTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent'
export type PanelRow = { key: string; cells: string[]; tone?: PanelTone }
export type PanelRows = { columns: string[]; rows: PanelRow[]; truncated: boolean }
export type PanelSection = {
  title?: string
  counters: { label: string; value: number }[]
  fields: { label: string; value: string }[]
  table?: PanelRows
}
export type PanelData = { sections: PanelSection[]; truncated: boolean }
export type PanelMeta = {
  name: string
  label: string
  icon?: string
  pollSeconds: number
  refreshSeconds: number
  /** Who pays for --fetch (for example "claude"); set means never fetch unasked. */
  cost?: string
  backgroundSeconds?: number
  actions?: PanelAction[]
}

export class PanelContractError extends Error {
  constructor(
    readonly verb: PanelVerb,
    message: string
  ) {
    super(`--${verb}: ${message}`)
    this.name = 'PanelContractError'
  }
}

const shortText = z.string().max(200)
const seconds = z.coerce.number().finite().nonnegative().max(MAX_INTERVAL_SECONDS)
const metaFields = {
  label: shortText.min(1).optional(),
  icon: shortText.optional(),
  poll: seconds.optional(),
  refresh: seconds.optional(),
  cost: z.union([shortText, z.literal(false), z.null()]).optional(),
  background: z.union([seconds, z.literal(false), z.null(), z.literal('')]).optional()
}
const metaSchema = z.looseObject({
  ...metaFields,
  actions: panelActionsSchema.optional()
})
const overrideSchema = z.strictObject(metaFields)
export type PanelMetaOverride = z.infer<typeof overrideSchema>

export type PanelRequest =
  | { verb: 'meta' | 'rows' | 'data' | 'fetch' }
  | { verb: 'run'; key: string; row: string }

/** Argv for one verb; `--session` names the directory of the workspace in view. */
export function panelArgs(request: PanelRequest, sessionDir?: string): string[] {
  const args = [`--${request.verb}`]
  if (request.verb === 'run') {
    for (const value of [request.key, request.row]) {
      if (value.includes('\0') || value.length > PANEL_MAX_CELL * 4) {
        throw new PanelContractError('run', 'the key or row is not a valid argument')
      }
      args.push(value)
    }
  }
  return sessionDir ? [...args, '--session', sessionDir] : args
}

function parseJson(verb: PanelVerb, stdout: string): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    throw new PanelContractError(verb, 'output is not valid JSON')
  }
}

function applyFields(meta: PanelMeta, fields: PanelMetaOverride): PanelMeta {
  const next = { ...meta }
  if (fields.label) {
    next.label = fields.label
  }
  if (fields.icon !== undefined) {
    next.icon = fields.icon || undefined
  }
  if (fields.poll !== undefined) {
    next.pollSeconds = Math.max(1, fields.poll || DEFAULT_PANEL_POLL_SECONDS)
  }
  if (fields.refresh !== undefined) {
    next.refreshSeconds = Math.max(1, fields.refresh || DEFAULT_PANEL_REFRESH_SECONDS)
  }
  if (fields.cost !== undefined) {
    next.cost = fields.cost || undefined
  }
  if (fields.background !== undefined) {
    next.backgroundSeconds = fields.background
      ? Math.max(MIN_BACKGROUND_SECONDS, fields.background)
      : undefined
  }
  return next
}

export function defaultPanelMeta(name: string): PanelMeta {
  return {
    name,
    label: name,
    pollSeconds: DEFAULT_PANEL_POLL_SECONDS,
    refreshSeconds: DEFAULT_PANEL_REFRESH_SECONDS
  }
}

export function parsePanelMeta(name: string, stdout: string): PanelMeta {
  const parsed = metaSchema.safeParse(parseJson('meta', stdout))
  if (!parsed.success) {
    throw new PanelContractError('meta', z.prettifyError(parsed.error))
  }
  const { actions, ...fields } = parsed.data
  const meta = applyFields(defaultPanelMeta(name), fields)
  return actions?.length ? { ...meta, actions } : meta
}

/** A hub override wins over the script; a costly panel never refreshes in the background. */
export function applyPanelOverride(meta: PanelMeta, override?: PanelMetaOverride): PanelMeta {
  const next = override ? applyFields(meta, override) : { ...meta }
  if (next.cost) {
    delete next.backgroundSeconds
  }
  return next
}

/** Reads `panels.meta.<name>` from workspace.json, keeping the valid entries. */
export function parsePanelOverrides(config: unknown): {
  overrides: Map<string, PanelMetaOverride>
  problems: string[]
} {
  const overrides = new Map<string, PanelMetaOverride>()
  const problems: string[] = []
  const shape = z
    .looseObject({
      panels: z.looseObject({ meta: z.record(z.string(), z.unknown()).optional() }).optional()
    })
    .safeParse(config)
  if (!shape.success) {
    return { overrides, problems: ['workspace.json: panels.meta must be an object'] }
  }
  for (const [name, value] of Object.entries(shape.data.panels?.meta ?? {})) {
    const parsed = overrideSchema.safeParse(value)
    if (parsed.success) {
      overrides.set(name, parsed.data)
    } else {
      problems.push(`workspace.json panels.meta.${name}: ${z.prettifyError(parsed.error)}`)
    }
  }
  return { overrides, problems }
}

const ESC = String.fromCharCode(27)
const ANSI_PATTERN = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g')
const ANSI_TONES: [RegExp, PanelTone][] = [
  [new RegExp(`${ESC}\\[(?:\\d+;)*(?:31|91)(?:;\\d+)*m`), 'danger'],
  [new RegExp(`${ESC}\\[(?:\\d+;)*(?:33|93)(?:;\\d+)*m`), 'warning'],
  [new RegExp(`${ESC}\\[(?:\\d+;)*(?:32|92)(?:;\\d+)*m`), 'success']
]

const clip = (text: string): string => text.replace(ANSI_PATTERN, '').slice(0, PANEL_MAX_CELL)

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const tone = z.enum(['neutral', 'success', 'warning', 'danger', 'accent'])
const rowsSchema = z.object({
  columns: z.array(z.string()).max(PANEL_MAX_COLUMNS).optional(),
  rows: z.array(
    z.object({
      key: z.union([z.string().min(1), z.number()]),
      cells: z.array(scalar).max(PANEL_MAX_COLUMNS),
      tone: tone.optional()
    })
  )
})

/**
 * `--rows` is one line per row, `key<TAB>text[<TAB>more]`, with ANSI red, yellow or green as the
 * tone; or one JSON document `{columns?, rows: [{key, cells, tone?}]}`.
 */
export function parsePanelRows(stdout: string): PanelRows {
  let columns: string[] = []
  let rows: PanelRow[]
  if (stdout.trimStart().startsWith('{')) {
    const parsed = rowsSchema.safeParse(parseJson('rows', stdout))
    if (!parsed.success) {
      throw new PanelContractError('rows', z.prettifyError(parsed.error))
    }
    columns = (parsed.data.columns ?? []).map(clip)
    rows = parsed.data.rows.map((row) => ({
      key: String(row.key),
      cells: row.cells.map((value) => clip(String(value ?? ''))),
      ...(row.tone ? { tone: row.tone } : {})
    }))
  } else {
    rows = stdout
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line, index) => {
        const [key, ...cells] = line.split('\t')
        if (cells.length === 0) {
          throw new PanelContractError('rows', `line ${index + 1} has no tab after the key`)
        }
        const matched = ANSI_TONES.find(([pattern]) => pattern.test(line))
        return {
          key: key!.replace(ANSI_PATTERN, ''),
          cells: cells.slice(0, PANEL_MAX_COLUMNS).map(clip),
          ...(matched ? { tone: matched[1] } : {})
        }
      })
  }
  // Keys address rows, so a repeated or oversized one cannot be offered.
  const seen = new Set<string>()
  const unique = rows.filter((row) => {
    if (!row.key || row.key.length > PANEL_MAX_CELL || seen.has(row.key)) {
      return false
    }
    seen.add(row.key)
    return true
  })
  return {
    columns,
    rows: unique.slice(0, PANEL_MAX_ROWS),
    truncated: unique.length > PANEL_MAX_ROWS || unique.length < rows.length
  }
}

type Json = z.infer<ReturnType<typeof z.json>>
const isRecord = (value: Json): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asText = (value: Json): string =>
  clip(typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? ''))

function tableFrom(items: Json[]): PanelRows {
  const columns: string[] = []
  for (const item of items.slice(0, PANEL_MAX_ROWS)) {
    for (const column of isRecord(item) ? Object.keys(item) : ['value']) {
      if (column !== 'tone' && !columns.includes(column) && columns.length < PANEL_MAX_COLUMNS) {
        columns.push(column)
      }
    }
  }
  return {
    columns: columns.map(clip),
    rows: items.slice(0, PANEL_MAX_ROWS).map((item, index) => {
      const record = isRecord(item) ? item : { value: item }
      const rowTone = tone.safeParse(record.tone)
      return {
        key: String(index),
        cells: columns.map((column) => asText(record[column] ?? null)),
        ...(rowTone.success ? { tone: rowTone.data } : {})
      }
    }),
    truncated: items.length > PANEL_MAX_ROWS
  }
}

/**
 * Turns any `--data` JSON document into sections: numbers are counters, other scalars key-value
 * fields, objects grouped sections and arrays tables.
 */
export function parsePanelData(stdout: string): PanelData {
  const parsed = z.json().safeParse(parseJson('data', stdout))
  if (!parsed.success) {
    throw new PanelContractError('data', 'output is not a JSON document')
  }
  const sections: PanelSection[] = []
  let truncated = false
  const visit = (value: Json, title: string | undefined, depth: number): void => {
    if (sections.length >= MAX_SECTIONS) {
      truncated = true
      return
    }
    const section: PanelSection = { ...(title ? { title } : {}), counters: [], fields: [] }
    sections.push(section)
    if (Array.isArray(value)) {
      section.table = tableFrom(value)
      return
    }
    if (!isRecord(value)) {
      section.fields.push({ label: 'value', value: asText(value) })
      return
    }
    const nested: [string, Json][] = []
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'object' && entry !== null && depth < MAX_DEPTH) {
        nested.push([key, entry])
      } else if (section.counters.length + section.fields.length >= MAX_FIELDS) {
        truncated = true
      } else if (typeof entry === 'number') {
        section.counters.push({ label: clip(key), value: entry })
      } else {
        section.fields.push({ label: clip(key), value: asText(entry) })
      }
    }
    for (const [key, entry] of nested) {
      visit(entry, clip(title ? `${title} / ${key}` : key), depth + 1)
    }
  }
  visit(parsed.data, undefined, 0)
  return {
    sections: sections.filter(
      (section) => section.table || section.counters.length > 0 || section.fields.length > 0
    ),
    truncated
  }
}
