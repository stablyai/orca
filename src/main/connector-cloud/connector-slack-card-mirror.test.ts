import { describe, expect, it } from 'vitest'
import * as cloud from '../../../cloud/packages/connector-contract/src/slack-card'
import * as mirror from '#shared/connectors/connector-slack-card'

const LIMITS = cloud.SLACK_CARD_LIMITS
const CARD_COUNT = 2_000

/** A repeatable stream of cards: mostly valid parts, so a rare broken one is what decides the verdict. */
function createCardGenerator(seed: number): () => unknown {
  let state = seed
  const random = (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return (state >>> 8) / 0x1000000
  }
  const pick = <T>(choices: readonly T[]): T => choices[Math.floor(random() * choices.length)]!
  const rarely = (): boolean => random() < 0.04

  const text = (max: number): unknown =>
    rarely()
      ? pick(['', '   ', 'x'.repeat(max + 1), '\u{1F600}'.repeat(max + 1), 7, null, undefined])
      : pick(['a', '  padded  ', 'x'.repeat(max), '\u{1F600}'.repeat(max)])
  const label = (index: number, max: number): unknown =>
    rarely() ? text(max) : `${rarely() ? 0 : index}`.padEnd(pick([1, max]), '.')
  const part = (fields: Record<string, unknown>): unknown => ({
    ...fields,
    ...(rarely() && { extra: 1 })
  })
  const number = (): unknown =>
    rarely() ? pick([0, -1, Number.NaN, Infinity, '3']) : pick([1, 2.5])
  const list = (max: number, item: (index: number) => unknown): unknown => {
    if (rarely()) {
      return pick([undefined, 'list', {}])
    }
    const length = rarely() ? pick([0, max + 1]) : pick([1, 2, 3, max])
    return Array.from({ length }, (_, index) => item(index))
  }
  const url = (): string =>
    rarely()
      ? pick([
          '',
          'orca.dev',
          'ftp://orca.dev/a',
          `https://orca.dev/${'x'.repeat(LIMITS.maxLinkUrlChars)}`
        ])
      : pick([
          'https://orca.dev/a',
          ' https://orca.dev/a ',
          'http://orca.dev/a',
          'https://localhost/a'
        ])
  const wrongLength = (max: number, item: (index: number) => unknown): unknown[] =>
    Array.from({ length: pick([0, 3, max + 1]) }, (_, index) => item(index))

  const block = (type: string): Record<string, unknown> => {
    switch (type) {
      case 'text':
        return { text: text(LIMITS.maxTextChars), ...(rarely() && { muted: pick([true, false]) }) }
      case 'fields':
        return {
          fields: list(LIMITS.maxFields, () =>
            part({
              label: text(pick([20, LIMITS.maxFieldFormattedChars - 4])),
              value: text(20)
            })
          )
        }
      case 'table': {
        const width = pick([1, 2, LIMITS.maxTableColumns])
        const cell = pick(['', ' c ', 'x'.repeat(10), 'x'.repeat(LIMITS.maxTableChars / 2)])
        return {
          caption: text(LIMITS.maxTableCaptionChars),
          columns: rarely()
            ? wrongLength(LIMITS.maxTableColumns, () => text(LIMITS.maxTableChars))
            : Array.from({ length: width }, () => 'column'),
          rows: list(LIMITS.maxTableRows, () =>
            rarely()
              ? wrongLength(LIMITS.maxTableColumns, () => pick([cell, Number.NaN]))
              : Array.from({ length: width }, () => pick([cell, 4]))
          )
        }
      }
      case 'chart': {
        const points = pick([1, 2, LIMITS.maxChartPoints])
        const axis = rarely()
          ? { xLabel: text(LIMITS.maxChartAxisLabelChars), yLabel: text(50) }
          : {}
        return {
          title: text(LIMITS.maxChartTitleChars),
          chart: pick([
            part({
              kind: 'pie',
              segments: list(LIMITS.maxChartPieSegments, (index) =>
                part({ label: label(index, LIMITS.maxChartLabelChars), value: number() })
              )
            }),
            part({
              kind: rarely() ? 'radar' : pick(cloud.SLACK_CARD_SERIES_CHART_KINDS),
              categories: rarely()
                ? wrongLength(LIMITS.maxChartPoints, String)
                : Array.from({ length: points }, (_, index) =>
                    label(index, LIMITS.maxChartLabelChars)
                  ),
              series: list(LIMITS.maxChartSeries, (index) =>
                part({
                  name: label(index, LIMITS.maxChartLabelChars),
                  values: rarely()
                    ? wrongLength(LIMITS.maxChartPoints, number)
                    : Array.from({ length: points }, number)
                })
              ),
              ...axis
            })
          ])
        }
      }
      case 'image':
        return { url: url(), alt: text(LIMITS.maxImageAltChars) }
      case 'links':
        return {
          links: list(LIMITS.maxLinks, () =>
            part({ label: text(LIMITS.maxLinkLabelChars), url: url() })
          )
        }
      default:
        return {}
    }
  }

  const blockOf = (type: string): unknown =>
    part({ type: rarely() ? pick(['button', 'video', 3]) : type, ...block(type) })
  const blocksOf = (count: number, types: readonly string[]): unknown[] =>
    Array.from({ length: count }, () => blockOf(pick(types)))
  const fullText = { type: 'text', text: 'x'.repeat(LIMITS.maxTextChars) }
  const blockLists = [
    () => blocksOf(pick([1, 1, 2, 4]), cloud.SLACK_CARD_BLOCK_TYPES),
    // Fills the card, so the message states the text length counted for the first blocks.
    () => [
      ...blocksOf(2, cloud.SLACK_CARD_BLOCK_TYPES),
      ...Array.from({ length: 13 }, () => fullText)
    ],
    () => blocksOf(pick([0, 47, 48, 49, 50]), ['divider']),
    () => list(3, () => pick([null, 'block', {}]))
  ]

  return () => ({
    title: text(LIMITS.maxTitleChars),
    ...(random() < 0.3 && { subtitle: text(LIMITS.maxSubtitleChars) }),
    blocks: pick([0, 0, 0, 0, 1, 1, 1, 2, 3].map((index) => blockLists[index]!))(),
    ...(rarely() && { color: 'red', footer: '' })
  })
}

describe('src/shared/connectors/connector-slack-card, the copy of cloud/packages/connector-contract', () => {
  it('has the same limits and names', () => {
    expect(mirror.SLACK_CARD_LIMITS).toEqual(cloud.SLACK_CARD_LIMITS)
    expect(mirror.SLACK_CARD_BLOCK_TYPES).toEqual(cloud.SLACK_CARD_BLOCK_TYPES)
    expect(mirror.SLACK_CARD_SERIES_CHART_KINDS).toEqual(cloud.SLACK_CARD_SERIES_CHART_KINDS)
  })

  it('gives generated cards the same verdict, cleaned card and messages', () => {
    const nextCard = createCardGenerator(1)
    let accepted = 0
    for (let index = 0; index < CARD_COUNT; index += 1) {
      const card = nextCard()
      const verdict = cloud.validateSlackCard(card)
      accepted += verdict.ok ? 1 : 0
      expect(mirror.validateSlackCard(card), `card ${index}: change both copies together`).toEqual(
        verdict
      )
    }
    // Neither verdict may crowd out the other, or the comparison proves nothing.
    expect(accepted).toBeGreaterThan(CARD_COUNT / 10)
    expect(accepted).toBeLessThan((CARD_COUNT * 9) / 10)
  })

  it('lets images come from the same hosts', () => {
    const octets = [
      0, 1, 2, 10, 15, 16, 18, 19, 20, 31, 32, 51, 63, 64, 100, 113, 127, 128, 168, 254
    ]
    const firstOctets = [0, 1, 10, 11, 100, 127, 169, 172, 192, 198, 203, 223, 224]
    const words = '0 1 1ff 200 db8 fff 1000 1fff 2000 2001 2002 3fff 4000'.split(' ')
    const names = [
      'orca.dev',
      'localhost',
      'home.arpa',
      'invalid',
      'test',
      'example',
      'example.com',
      'example.net',
      'example.org',
      'local',
      'internal',
      'localdomain',
      'lan',
      'corp',
      'intranet'
    ]
    const hosts = [
      ...firstOctets.flatMap((a) =>
        octets.flatMap((b) => [0, 1, 2, 100, 113].map((c) => `${a}.${b}.${c}.9`))
      ),
      ...words.flatMap((a) => words.map((b) => `[${a}:${b}::1]`)),
      '[::]',
      '[::1]',
      '[2606::]',
      '[2606:0:0:0:0:0:0:1]',
      '[::ffff:8.8.8.8]',
      ...names.flatMap((name) => [name, `${name}.`, `a.${name}`, `a${name}`, name.toUpperCase()])
    ]
    for (const host of hosts) {
      const image = { type: 'image', url: `https://${host}/a.png`, alt: 'a' }
      const card = { title: 'Image', blocks: [image] }
      expect(mirror.validateSlackCard(card), host).toEqual(cloud.validateSlackCard(card))
    }
  })
})
