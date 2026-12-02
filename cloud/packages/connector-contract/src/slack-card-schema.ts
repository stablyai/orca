import { z } from 'zod'
import {
  boundedArray,
  checkUnique,
  codePointLength,
  SLACK_CARD_LIMITS,
  SLACK_CARD_SERIES_CHART_KINDS,
  trimmedString,
  validUrl
} from './slack-card-limits.js'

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
    fields: boundedArray(
      SlackCardFieldSchema,
      1,
      SLACK_CARD_LIMITS.maxFields,
      'must have at least 1 field',
      `at most ${SLACK_CARD_LIMITS.maxFields} fields per group`
    )
  })
  .strict()

const SlackCardTableCellSchema = z.union([
  z.string().transform((value) => value.trim()),
  finiteNumber
])

const SlackCardTableRowSchema = boundedArray(
  SlackCardTableCellSchema,
  0,
  SLACK_CARD_LIMITS.maxTableColumns,
  'row must be an array',
  `at most ${SLACK_CARD_LIMITS.maxTableColumns} cells per row`
)

const SlackCardTableBlockSchema = z
  .object({
    type: z.literal('table'),
    caption: trimmedString(SLACK_CARD_LIMITS.maxTableCaptionChars, 'caption'),
    columns: boundedArray(
      trimmedString(SLACK_CARD_LIMITS.maxTableChars, 'column header'),
      1,
      SLACK_CARD_LIMITS.maxTableColumns,
      'must have at least 1 column',
      `at most ${SLACK_CARD_LIMITS.maxTableColumns} columns`
    ),
    rows: boundedArray(
      SlackCardTableRowSchema,
      1,
      SLACK_CARD_LIMITS.maxTableRows,
      'must have at least 1 row',
      `at most ${SLACK_CARD_LIMITS.maxTableRows} rows`
    )
  })
  .strict()
  .superRefine((table, ctx) => {
    if (
      !Array.isArray(table.columns) ||
      !Array.isArray(table.rows) ||
      table.columns.length > SLACK_CARD_LIMITS.maxTableColumns ||
      table.rows.length > SLACK_CARD_LIMITS.maxTableRows
    ) {
      return
    }
    let totalChars = 0
    for (const column of table.columns) {
      if (typeof column !== 'string') {
        return
      }
      totalChars += codePointLength(column)
    }
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
      const row = table.rows[rowIndex]
      if (!Array.isArray(row) || row.length > SLACK_CARD_LIMITS.maxTableColumns) {
        return
      }
      if (row.length !== table.columns.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['rows', rowIndex],
          message: `${row.length} cells for ${table.columns.length} columns`
        })
      }
      for (const cell of row) {
        if (typeof cell !== 'string' && typeof cell !== 'number') {
          return
        }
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
    segments: boundedArray(
      SlackCardPieSegmentSchema,
      1,
      SLACK_CARD_LIMITS.maxChartPieSegments,
      'must have at least 1 segment',
      `at most ${SLACK_CARD_LIMITS.maxChartPieSegments} segments`
    )
  })
  .strict()
  .superRefine((chart, ctx) => {
    if (
      !Array.isArray(chart.segments) ||
      chart.segments.length > SLACK_CARD_LIMITS.maxChartPieSegments
    ) {
      return
    }
    const labels: string[] = []
    for (const segment of chart.segments) {
      if (!segment || typeof segment !== 'object' || typeof segment.label !== 'string') {
        return
      }
      labels.push(segment.label)
    }
    checkUnique(
      labels,
      ctx,
      (index) => ['segments', index, 'label'],
      (label) => `duplicate segment label "${label}"; segment labels must be unique`
    )
  })

const SlackCardSeriesSchema = z
  .object({
    name: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'series name'),
    values: boundedArray(
      finiteNumber,
      1,
      SLACK_CARD_LIMITS.maxChartPoints,
      'must have at least 1 value',
      `at most ${SLACK_CARD_LIMITS.maxChartPoints} values per series`
    )
  })
  .strict()

const SlackCardSeriesChartSchema = z
  .object({
    kind: z.enum(SLACK_CARD_SERIES_CHART_KINDS),
    categories: boundedArray(
      trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'category'),
      1,
      SLACK_CARD_LIMITS.maxChartPoints,
      'must have at least 1 category',
      `at most ${SLACK_CARD_LIMITS.maxChartPoints} categories`
    ),
    series: boundedArray(
      SlackCardSeriesSchema,
      1,
      SLACK_CARD_LIMITS.maxChartSeries,
      'must have at least 1 series',
      `at most ${SLACK_CARD_LIMITS.maxChartSeries} series`
    ),
    xLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'xLabel').optional(),
    yLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'yLabel').optional()
  })
  .strict()
  .superRefine((chart, ctx) => {
    if (
      !Array.isArray(chart.categories) ||
      !Array.isArray(chart.series) ||
      chart.categories.length > SLACK_CARD_LIMITS.maxChartPoints ||
      chart.series.length > SLACK_CARD_LIMITS.maxChartSeries
    ) {
      return
    }
    if (chart.categories.some((category) => typeof category !== 'string')) {
      return
    }
    checkUnique(
      chart.categories,
      ctx,
      (index) => ['categories', index],
      (category) => `duplicate category "${category}"; categories must be unique`
    )
    const seriesNames: string[] = []
    for (const series of chart.series) {
      if (
        !series ||
        typeof series !== 'object' ||
        typeof series.name !== 'string' ||
        !Array.isArray(series.values) ||
        series.values.length > SLACK_CARD_LIMITS.maxChartPoints
      ) {
        return
      }
      seriesNames.push(series.name)
    }
    checkUnique(
      seriesNames,
      ctx,
      (index) => ['series', index, 'name'],
      (name) => `duplicate series name "${name}"; series names must be unique`
    )
    for (let index = 0; index < chart.series.length; index++) {
      const series = chart.series[index]!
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
    url: validUrl(['https:'], SLACK_CARD_LIMITS.maxImageUrlChars, 'must start with https://', true),
    alt: trimmedString(SLACK_CARD_LIMITS.maxImageAltChars, 'alt')
  })
  .strict()

const SlackCardDividerBlockSchema = z.object({ type: z.literal('divider') }).strict()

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
    links: boundedArray(
      SlackCardLinkSchema,
      1,
      SLACK_CARD_LIMITS.maxLinks,
      'must have at least 1 link',
      `at most ${SLACK_CARD_LIMITS.maxLinks} links`
    )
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
