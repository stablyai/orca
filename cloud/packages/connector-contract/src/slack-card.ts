import { z } from 'zod'

export const SLACK_CARD_LIMITS = {
  maxBlocks: 50,
  maxTitleChars: 150,
  maxSubtitleChars: 3_000,
  maxTextChars: 3_000,
  maxFields: 10,
  maxFieldFormattedChars: 2_000,
  maxTables: 1,
  maxTableCaptionChars: 150,
  maxTableColumns: 20,
  maxTableRows: 100,
  maxTableChars: 10_000,
  maxCharts: 2,
  maxChartTitleChars: 50,
  maxChartLabelChars: 20,
  maxChartAxisLabelChars: 50,
  maxChartPieSegments: 12,
  maxChartPoints: 20,
  maxChartSeries: 12,
  maxImageUrlChars: 3_000,
  maxImageAltChars: 2_000,
  maxLinks: 25,
  maxLinkLabelChars: 75,
  maxLinkUrlChars: 3_000,
  maxFallbackTextChars: 39_000,
  maxIssues: 20
} as const

export const SLACK_CARD_BLOCK_TYPES = [
  'text',
  'fields',
  'table',
  'chart',
  'image',
  'divider',
  'links'
] as const

export const SLACK_CARD_SERIES_CHART_KINDS = ['bar', 'line', 'area'] as const

const BLOCK_TYPE_LIST = SLACK_CARD_BLOCK_TYPES.join(', ')

function codePointLength(value: string): number {
  return Array.from(value).length
}

function trimmedString(maxChars: number, label = 'value') {
  return z
    .string()
    .transform((value) => value.trim())
    .superRefine((value, ctx) => {
      const length = codePointLength(value)
      if (length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: `${label} cannot be empty`
        })
        return
      }
      if (length > maxChars) {
        ctx.addIssue({
          code: 'custom',
          message: `at most ${maxChars} characters (it has ${length})`
        })
      }
    })
}

function validUrl(protocols: readonly string[], maxChars: number, protocolHint: string) {
  return z
    .string()
    .transform((value) => value.trim())
    .superRefine((value, ctx) => {
      const length = codePointLength(value)
      if (length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'URL cannot be empty'
        })
        return
      }
      if (length > maxChars) {
        ctx.addIssue({
          code: 'custom',
          message: `at most ${maxChars} characters (it has ${length})`
        })
        return
      }
      let parsed: URL
      try {
        parsed = new URL(value)
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: protocolHint
        })
        return
      }
      if (!protocols.includes(parsed.protocol) || parsed.hostname.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: protocolHint
        })
      }
    })
}

const finiteNumber = z
  .number()
  .refine((value) => Number.isFinite(value), { message: 'must be a finite number' })

const SlackCardFieldSchema = z
  .object({
    label: trimmedString(SLACK_CARD_LIMITS.maxFieldFormattedChars, 'label'),
    value: trimmedString(SLACK_CARD_LIMITS.maxFieldFormattedChars, 'value')
  })
  .strict()
  .superRefine((field, ctx) => {
    // Formatted as `*label*\nvalue` (+3 for the two asterisks and newline).
    const formattedLength = codePointLength(field.label) + codePointLength(field.value) + 3
    if (formattedLength > SLACK_CARD_LIMITS.maxFieldFormattedChars) {
      ctx.addIssue({
        code: 'custom',
        message: `formatted field (*label*\\nvalue) must be at most ${SLACK_CARD_LIMITS.maxFieldFormattedChars} characters (it has ${formattedLength})`
      })
    }
  })

const SlackCardTextBlockSchema = z
  .object({
    type: z.literal('text'),
    text: trimmedString(SLACK_CARD_LIMITS.maxTextChars, 'text'),
    muted: z.literal(true).optional()
  })
  .strict()

const SlackCardFieldsBlockSchema = z
  .object({
    type: z.literal('fields'),
    fields: z
      .array(SlackCardFieldSchema)
      .min(1, { message: 'must have at least 1 field' })
      .max(SLACK_CARD_LIMITS.maxFields, {
        message: `at most ${SLACK_CARD_LIMITS.maxFields} fields per group`
      })
  })
  .strict()

const SlackCardTableCellSchema = z.union([
  z.string().transform((value) => value.trim()),
  finiteNumber
])

const SlackCardTableBlockSchema = z
  .object({
    type: z.literal('table'),
    caption: trimmedString(SLACK_CARD_LIMITS.maxTableCaptionChars, 'caption'),
    columns: z
      .array(trimmedString(SLACK_CARD_LIMITS.maxTableChars, 'column header'))
      .min(1, { message: 'must have at least 1 column' })
      .max(SLACK_CARD_LIMITS.maxTableColumns, {
        message: `at most ${SLACK_CARD_LIMITS.maxTableColumns} columns`
      }),
    rows: z
      .array(z.array(SlackCardTableCellSchema))
      .min(1, { message: 'must have at least 1 row' })
      .max(SLACK_CARD_LIMITS.maxTableRows, {
        message: `at most ${SLACK_CARD_LIMITS.maxTableRows} rows`
      })
  })
  .strict()
  .superRefine((table, ctx) => {
    let totalChars = 0
    for (const column of table.columns) {
      totalChars += codePointLength(column)
    }
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
      const row = table.rows[rowIndex]!
      if (row.length !== table.columns.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['rows', rowIndex],
          message: `${row.length} cells for ${table.columns.length} columns`
        })
      }
      for (const cell of row) {
        totalChars += codePointLength(String(cell))
      }
    }
    if (totalChars > SLACK_CARD_LIMITS.maxTableChars) {
      ctx.addIssue({
        code: 'custom',
        message: `table headers and cells must be at most ${SLACK_CARD_LIMITS.maxTableChars} characters total (it has ${totalChars})`
      })
    }
  })

const SlackCardPieSegmentSchema = z
  .object({
    label: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'label'),
    value: finiteNumber.refine((value) => value > 0, { message: 'must be greater than 0' })
  })
  .strict()

const SlackCardPieChartSchema = z
  .object({
    kind: z.literal('pie'),
    segments: z
      .array(SlackCardPieSegmentSchema)
      .min(1, { message: 'must have at least 1 segment' })
      .max(SLACK_CARD_LIMITS.maxChartPieSegments, {
        message: `at most ${SLACK_CARD_LIMITS.maxChartPieSegments} segments`
      })
  })
  .strict()
  .superRefine((chart, ctx) => {
    const seen = new Set<string>()
    for (let index = 0; index < chart.segments.length; index++) {
      const label = chart.segments[index]!.label
      if (seen.has(label)) {
        ctx.addIssue({
          code: 'custom',
          path: ['segments', index, 'label'],
          message: `duplicate segment label "${label}"; segment labels must be unique`
        })
      } else {
        seen.add(label)
      }
    }
  })

const SlackCardSeriesSchema = z
  .object({
    name: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'series name'),
    values: z.array(finiteNumber).min(1, { message: 'must have at least 1 value' })
  })
  .strict()

const SlackCardSeriesChartSchema = z
  .object({
    kind: z.enum(SLACK_CARD_SERIES_CHART_KINDS),
    categories: z
      .array(trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'category'))
      .min(1, { message: 'must have at least 1 category' })
      .max(SLACK_CARD_LIMITS.maxChartPoints, {
        message: `at most ${SLACK_CARD_LIMITS.maxChartPoints} categories`
      }),
    series: z
      .array(SlackCardSeriesSchema)
      .min(1, { message: 'must have at least 1 series' })
      .max(SLACK_CARD_LIMITS.maxChartSeries, {
        message: `at most ${SLACK_CARD_LIMITS.maxChartSeries} series`
      }),
    xLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'xLabel').optional(),
    yLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'yLabel').optional()
  })
  .strict()
  .superRefine((chart, ctx) => {
    const seenCategories = new Set<string>()
    for (let index = 0; index < chart.categories.length; index++) {
      const category = chart.categories[index]!
      if (seenCategories.has(category)) {
        ctx.addIssue({
          code: 'custom',
          path: ['categories', index],
          message: `duplicate category "${category}"; categories must be unique`
        })
      } else {
        seenCategories.add(category)
      }
    }
    const seenSeries = new Set<string>()
    for (let index = 0; index < chart.series.length; index++) {
      const series = chart.series[index]!
      if (seenSeries.has(series.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['series', index, 'name'],
          message: `duplicate series name "${series.name}"; series names must be unique`
        })
      } else {
        seenSeries.add(series.name)
      }
      if (series.values.length !== chart.categories.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['series', index, 'values'],
          message: `${series.values.length} values for ${chart.categories.length} categories`
        })
      }
    }
  })

const SlackCardChartBlockSchema = z
  .object({
    type: z.literal('chart'),
    title: trimmedString(SLACK_CARD_LIMITS.maxChartTitleChars, 'title'),
    chart: z.discriminatedUnion('kind', [SlackCardPieChartSchema, SlackCardSeriesChartSchema])
  })
  .strict()

const SlackCardImageBlockSchema = z
  .object({
    type: z.literal('image'),
    url: validUrl(['https:'], SLACK_CARD_LIMITS.maxImageUrlChars, 'must start with https://'),
    alt: trimmedString(SLACK_CARD_LIMITS.maxImageAltChars, 'alt')
  })
  .strict()

const SlackCardDividerBlockSchema = z
  .object({
    type: z.literal('divider')
  })
  .strict()

const SlackCardLinkSchema = z
  .object({
    label: trimmedString(SLACK_CARD_LIMITS.maxLinkLabelChars, 'label'),
    url: validUrl(
      ['https:', 'http:'],
      SLACK_CARD_LIMITS.maxLinkUrlChars,
      'must be a valid http:// or https:// URL'
    )
  })
  .strict()

const SlackCardLinksBlockSchema = z
  .object({
    type: z.literal('links'),
    links: z
      .array(SlackCardLinkSchema)
      .min(1, { message: 'must have at least 1 link' })
      .max(SLACK_CARD_LIMITS.maxLinks, {
        message: `at most ${SLACK_CARD_LIMITS.maxLinks} links`
      })
  })
  .strict()

export const SlackCardBlockSchema = z.discriminatedUnion('type', [
  SlackCardTextBlockSchema,
  SlackCardFieldsBlockSchema,
  SlackCardTableBlockSchema,
  SlackCardChartBlockSchema,
  SlackCardImageBlockSchema,
  SlackCardDividerBlockSchema,
  SlackCardLinksBlockSchema
])

export type SlackCardBlock = z.infer<typeof SlackCardBlockSchema>

function estimateFallbackTextLength(card: {
  title: string
  subtitle?: string
  blocks: readonly SlackCardBlock[]
}): number {
  let length = codePointLength(card.title)
  if (card.subtitle) {
    length += 1 + codePointLength(card.subtitle)
  }
  for (const block of card.blocks) {
    switch (block.type) {
      case 'text':
        length += 2 + codePointLength(block.text)
        break
      case 'fields':
        for (const field of block.fields) {
          length += 3 + codePointLength(field.label) + codePointLength(field.value)
        }
        break
      case 'table':
        length += 10 + codePointLength(block.caption)
        for (const col of block.columns) {
          length += 3 + codePointLength(col)
        }
        for (const row of block.rows) {
          length += 2
          for (const cell of row) {
            length += 3 + codePointLength(String(cell))
          }
        }
        break
      case 'chart':
        length += 3 + codePointLength(block.title)
        if (block.chart.kind === 'pie') {
          for (const seg of block.chart.segments) {
            length += 5 + codePointLength(seg.label) + String(seg.value).length
          }
        } else {
          for (const series of block.chart.series) {
            length += 4 + codePointLength(series.name)
            for (let i = 0; i < block.chart.categories.length; i++) {
              length +=
                5 +
                codePointLength(block.chart.categories[i] ?? '') +
                String(series.values[i] ?? '').length
            }
          }
        }
        break
      case 'image':
        length += 4 + codePointLength(block.alt) + codePointLength(block.url)
        break
      case 'divider':
        length += 4
        break
      case 'links':
        for (const link of block.links) {
          length += 4 + codePointLength(link.label) + codePointLength(link.url)
        }
        break
    }
  }
  return length
}

export const SlackCardSchema = z
  .object({
    title: trimmedString(SLACK_CARD_LIMITS.maxTitleChars, 'title'),
    subtitle: trimmedString(SLACK_CARD_LIMITS.maxSubtitleChars, 'subtitle').optional(),
    blocks: z.array(SlackCardBlockSchema).min(1, { message: 'must have at least 1 block' })
  })
  .strict()
  .superRefine((card, ctx) => {
    const compiledBlocks = 1 + (card.subtitle !== undefined ? 1 : 0) + card.blocks.length
    if (compiledBlocks > SLACK_CARD_LIMITS.maxBlocks) {
      ctx.addIssue({
        code: 'custom',
        path: ['blocks'],
        message: `card compiles to ${compiledBlocks} blocks; at most ${SLACK_CARD_LIMITS.maxBlocks} (including title and optional subtitle)`
      })
    }

    let tables = 0
    let charts = 0
    for (let index = 0; index < card.blocks.length; index++) {
      const block = card.blocks[index]!
      if (block.type === 'table') {
        tables++
        if (tables > SLACK_CARD_LIMITS.maxTables) {
          ctx.addIssue({
            code: 'custom',
            path: ['blocks', index],
            message: `at most ${SLACK_CARD_LIMITS.maxTables} table per card`
          })
        }
      } else if (block.type === 'chart') {
        charts++
        if (charts > SLACK_CARD_LIMITS.maxCharts) {
          ctx.addIssue({
            code: 'custom',
            path: ['blocks', index],
            message: `at most ${SLACK_CARD_LIMITS.maxCharts} charts per card`
          })
        }
      }
    }

    const fallbackLength = estimateFallbackTextLength(card)
    if (fallbackLength > SLACK_CARD_LIMITS.maxFallbackTextChars) {
      ctx.addIssue({
        code: 'custom',
        message: `card text exceeds ${SLACK_CARD_LIMITS.maxFallbackTextChars} characters (estimated ${fallbackLength})`
      })
    }
  })

export type SlackCard = z.infer<typeof SlackCardSchema>

export type SlackCardValidationResult =
  | { ok: true; card: SlackCard }
  | { ok: false; issues: string[] }

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) {
    return 'card'
  }
  let out = ''
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${segment}]`
    } else {
      const key = String(segment)
      out += out.length === 0 ? key : `.${key}`
    }
  }
  return out
}

function readBlockType(input: unknown, blockIndex: unknown): unknown {
  if (typeof blockIndex !== 'number' || input === null || typeof input !== 'object') {
    return undefined
  }
  const blocks = 'blocks' in input ? input.blocks : undefined
  if (!Array.isArray(blocks)) {
    return undefined
  }
  const block: unknown = blocks[blockIndex]
  return block !== null && typeof block === 'object' && 'type' in block ? block.type : undefined
}

function formatZodIssue(issue: z.core.$ZodIssue, input: unknown): string {
  const pathText = formatIssuePath(issue.path)
  if (issue.code === 'invalid_union' && issue.path.length >= 2 && issue.path[0] === 'blocks') {
    if (issue.path.at(-1) === 'type') {
      const rawType = readBlockType(input, issue.path[1])
      if (rawType === 'button') {
        return `${pathText}: 'button' isn't a card block; use links`
      }
      if (typeof rawType === 'string') {
        return `${pathText}: '${rawType}' isn't a card block; allowed: ${BLOCK_TYPE_LIST}`
      }
      return `${pathText}: must be one of ${BLOCK_TYPE_LIST}`
    }
  }
  if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
    return `${pathText}: unknown ${issue.keys.length === 1 ? 'field' : 'fields'} ${issue.keys.map((key) => `'${key}'`).join(', ')}`
  }
  return `${pathText}: ${issue.message}`
}

export function validateSlackCard(input: unknown): SlackCardValidationResult {
  const parsed = SlackCardSchema.safeParse(input)
  if (parsed.success) {
    return { ok: true, card: parsed.data }
  }
  const issues = parsed.error.issues
    .slice(0, SLACK_CARD_LIMITS.maxIssues)
    .map((issue) => formatZodIssue(issue, input))
  return { ok: false, issues }
}
