import { describe, expect, it } from 'vitest'
import { SLACK_CARD_LIMITS, validateSlackCard, type SlackCard } from './slack-card.js'

function minimalCard(overrides: Partial<SlackCard> = {}): SlackCard {
  return {
    title: 'Deploy summary',
    blocks: [{ type: 'text', text: 'All checks passed.' }],
    ...overrides
  }
}

describe('validateSlackCard', () => {

  it('rejects non-public and reserved image URLs', () => {
    for (const url of [
      'http://assets.stably.ai/a.png',
      'https://127.0.0.1/a.png',
      'https://localhost/a.png',
      'https://localhost./a.png',
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[::ffff:169.254.169.254]/a.png',
      'https://metadata.google.internal/a.png',
      'https://198.18.0.1/a.png',
      'https://[fec0::1]/a.png',
      'https://home.arpa/a.png',
      'https://[::2]/a.png',
      'https://[::127.0.0.1]/a.png',
      'https://[3fff::1]/a.png',
      'https://asset.invalid/a.png',
      'https://[2001:100::1]/a.png',
      'https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/a.png',
      'https://example.com/a.png',
      'https://sub.example.org/a.png'
    ]) {
      expect(
        validateSlackCard(minimalCard({ blocks: [{ type: 'image', url, alt: 'Diagram' }] })).ok,
        url
      ).toBe(false)
    }
  })

  it('rejects oversized malformed table rows and charts before element traversal', () => {
    const result = validateSlackCard({
      title: 'Oversized row',
      blocks: [
        {
          type: 'table',
          caption: 'Wide',
          columns: ['A'],
          rows: [Array.from({ length: 10_000 }, () => null)]
        }
      ]
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues).toEqual(['blocks[0].rows[0]: at most 20 cells per row'])
    }

    const oversizedChart = validateSlackCard({
      title: 'Oversized chart',
      blocks: [
        {
          type: 'chart',
          title: 'Grid',
          chart: {
            kind: 'bar',
            categories: Array.from({ length: 3_000 }, (_, i) => `c${i}`),
            series: Array.from({ length: 3_000 }, (_, i) => ({ name: `s${i}`, values: [1] }))
          }
        }
      ]
    })
    expect(oversizedChart.ok).toBe(false)
    if (!oversizedChart.ok) {
      expect(oversizedChart.issues).toEqual([
        'blocks[0].chart.categories: at most 20 categories',
        'blocks[0].chart.series: at most 12 series'
      ])
    }

    const manyBadTables = validateSlackCard({
      title: 'Many tables',
      blocks: Array.from({ length: 49 }, () => ({
        type: 'table',
        caption: 'T',
        columns: Array.from({ length: 20 }, (_, i) => `C${i}`),
        rows: Array.from({ length: 100 }, () => Array.from({ length: 20 }, () => null))
      }))
    })
    expect(manyBadTables.ok).toBe(false)
    if (!manyBadTables.ok) {
      expect(manyBadTables.issues).toHaveLength(SLACK_CARD_LIMITS.maxIssues)
      expect(manyBadTables.issues[0]).toBe('blocks[1]: at most 1 table per card')
    }
  })
})
