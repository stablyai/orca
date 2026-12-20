import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type Definition,
  type DefinitionKind,
  type DefinitionService,
  type DefinitionSummary,
  type EngineContext,
  type Queryable
} from '../contracts'
import { scrubText } from '../mcp/redaction'

/** A panel text node holds 16 KiB, so a longer file would be saved cut short. */
const MAX_CONTENT_BYTES = 16 * 1024
// The name becomes a file or folder name on every system.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/

const kindSchema = z.enum(['agent', 'skill'])
export const nameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single dashes')
  .refine((name) => !WINDOWS_DEVICE.test(name), 'Windows reserves that name')
const inputSchema = z.strictObject({
  kind: kindSchema,
  name: nameSchema,
  content: z.string().min(1),
  version: z.number().int().positive().optional()
})

type DefinitionRow = {
  kind: DefinitionKind
  name: string
  content: string
  disabled: boolean
  version: number
  updated_at: Date
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Null when the file opens frontmatter that agent tools could not read. */
function frontmatter(content: string): Record<string, unknown> | null {
  const source = content.replace(/^\uFEFF/, '')
  if (!/^---\r?\n/.test(source)) {
    return {}
  }
  const match = /^---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(source)
  if (!match) {
    return null
  }
  try {
    const meta: unknown = parseYaml(match[1], { logLevel: 'error' }) ?? {}
    return isRecord(meta) ? meta : null
  } catch {
    return null
  }
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

/** Agents ignore a file whose frontmatter has no name or description, so blanks are filled. */
export function loadableContent(name: string, content: string): string {
  const meta = frontmatter(content)
  if (!meta || (filled(meta.name) && filled(meta.description))) {
    return content
  }
  const body = content.replace(/^\uFEFF?(---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$))?/, '')
  const summary = body.split('\n').find((line) => line.trim() !== '')
  const header = stringifyYaml({
    ...meta,
    name: filled(meta.name) ? meta.name : name,
    description: filled(meta.description) ? meta.description : (summary?.trim() ?? name)
  })
  return `---\n${header}---\n${body}`
}

function toDefinition(row: DefinitionRow): Definition {
  const description = frontmatter(row.content)?.description
  return {
    kind: row.kind,
    name: row.name,
    description: typeof description === 'string' ? description : null,
    disabled: row.disabled,
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
    content: row.content
  }
}

function toSummary(row: DefinitionRow): DefinitionSummary {
  const { content: _content, ...summary } = toDefinition(row)
  return summary
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new EngineError('invalid', z.prettifyError(result.error))
  }
  return result.data
}

/** What agents are told to do is for people to decide. */
function requireEditor(actor: Actor): void {
  if (
    actor.kind === 'agent' ||
    actor.kind === 'machine' ||
    !['owner', 'admin'].includes(actor.role)
  ) {
    throw new EngineError('forbidden', 'Only a person who is an owner or admin can change these')
  }
}

function checkContent(content: string): void {
  if (Buffer.byteLength(content) > MAX_CONTENT_BYTES) {
    throw new EngineError('invalid', 'The content is larger than 16 KiB')
  }
  if (!frontmatter(content)) {
    throw new EngineError('invalid', 'The frontmatter is not valid YAML')
  }
  // Every member reads these, so a secret must not be stored at all.
  if (scrubText(content, Number.POSITIVE_INFINITY) !== content) {
    throw new EngineError('invalid', 'This seems to hold a secret, so it was not saved')
  }
}

export function createDefinitionService(context: EngineContext): DefinitionService {
  async function find(
    db: Queryable,
    kind: DefinitionKind,
    name: string
  ): Promise<DefinitionRow | undefined> {
    const [row] = await db.query<DefinitionRow>(
      'SELECT * FROM definitions WHERE kind = $1 AND name = $2',
      [kind, name]
    )
    return row
  }

  async function record(tx: Queryable, actor: Actor, row: DefinitionRow): Promise<Definition> {
    const { kind, name, version, disabled } = row
    await context.events.append(tx, {
      ticketId: null,
      author: actor,
      type: 'definition-saved',
      data: { kind, name, version, disabled }
    })
    return toDefinition(row)
  }

  return {
    list: async () => {
      const rows = await context.db.query<DefinitionRow>(
        'SELECT * FROM definitions ORDER BY kind, name'
      )
      return rows.map(toSummary)
    },

    enabled: async () => {
      const rows = await context.db.query<DefinitionRow>(
        'SELECT * FROM definitions WHERE NOT disabled ORDER BY kind, name'
      )
      return rows.map(toDefinition)
    },

    get: async (_actor, kind, name) => {
      const row = await find(context.db, parse(kindSchema, kind), parse(nameSchema, name))
      if (!row) {
        throw new EngineError('not-found', `Unknown ${kind} ${name}`)
      }
      return toDefinition(row)
    },

    save: async (actor, input) => {
      requireEditor(actor)
      const { kind, name, content, version } = parse(inputSchema, input)
      checkContent(content)
      const now = context.clock.now()
      return context.db.transaction(async (tx) => {
        const [row] =
          version === undefined
            ? await tx.query<DefinitionRow>(
                `INSERT INTO definitions (kind, name, content, updated_at)
                 VALUES ($1, $2, $3, $4) ON CONFLICT (kind, name) DO NOTHING RETURNING *`,
                [kind, name, content, now]
              )
            : await tx.query<DefinitionRow>(
                `UPDATE definitions SET content = $3, updated_at = $4, version = version + 1
                 WHERE kind = $1 AND name = $2 AND version = $5 RETURNING *`,
                [kind, name, content, now, version]
              )
        if (row) {
          return record(tx, actor, row)
        }
        if (version === undefined) {
          throw new EngineError('invalid', `That ${kind} name is already used`)
        }
        if (await find(tx, kind, name)) {
          throw new EngineError('stale-version', 'It changed since you opened it. Open it again.')
        }
        throw new EngineError('not-found', `Unknown ${kind} ${name}`)
      })
    },

    setDisabled: async (actor, kind, name, disabled) => {
      requireEditor(actor)
      const key = [parse(kindSchema, kind), parse(nameSchema, name)]
      const value = parse(z.boolean(), disabled)
      return context.db.transaction(async (tx) => {
        const [row] = await tx.query<DefinitionRow>(
          `UPDATE definitions SET disabled = $3, updated_at = $4
           WHERE kind = $1 AND name = $2 RETURNING *`,
          [...key, value, context.clock.now()]
        )
        if (!row) {
          throw new EngineError('not-found', `Unknown ${kind} ${name}`)
        }
        return record(tx, actor, row)
      })
    }
  }
}
