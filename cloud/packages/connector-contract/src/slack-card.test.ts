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
  it('accepts a complete valid card covering every block type and trims strings', () => {
    const result = validateSlackCard({
      title: '  Deploy #42  ',
      subtitle: '  Production release  ',
      blocks: [
        { type: 'text', text: '  **Status:** green  ' },
        { type: 'text', text: 'Updated 2m ago', muted: true },
        {
          type: 'fields',
          fields: [
            { label: '  Env  ', value: '  prod  ' },
            { label: 'Commit', value: '`abc1234`' }
          ]
        },
        {
          type: 'table',
          caption: '  Service timings  ',
          columns: ['Service', 'P95 (ms)', 'Errors'],
          rows: [
            ['api', 120, 0],
            ['web', 85, '']
          ]
        },
        {
          type: 'chart',
          title: '  Latency by day  ',
          chart: {
            kind: 'bar',
            categories: ['Mon', 'Tue', 'Wed'],
            series: [
              { name: 'api', values: [100, 120, 110] },
              { name: 'web', values: [80, 90, 85] }
            ],
            xLabel: 'Day',
            yLabel: 'ms'
          }
        },
        {
          type: 'chart',
          title: 'Traffic share',
          chart: {
            kind: 'pie',
            segments: [
              { label: 'US', value: 65.5 },
              { label: 'EU', value: 34.5 }
            ]
          }
        },
        {
          type: 'image',
          url: 'https://example.com/chart.png',
          alt: 'Release architecture diagram'
        },
        { type: 'divider' },
        {
          type: 'links',
          links: [
            { label: 'Build log', url: 'https://example.com/builds/42' },
            { label: 'Docs', url: 'http://example.com/docs' }
          ]
        }
      ]
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.card.title).toBe('Deploy #42')
      expect(result.card.subtitle).toBe('Production release')
      expect(result.card.blocks[0]).toEqual({ type: 'text', text: '**Status:** green' })
    }
  })

  it.each([
    ['title at 150 chars', minimalCard({ title: 'a'.repeat(150) }), true],
    ['title at 151 chars', minimalCard({ title: 'a'.repeat(151) }), false],
    ['title at 150 emoji code points', minimalCard({ title: '🚀'.repeat(150) }), true],
    ['title at 151 emoji code points', minimalCard({ title: '🚀'.repeat(151) }), false],
    ['subtitle at 3000 chars', minimalCard({ subtitle: 's'.repeat(3_000) }), true],
    ['subtitle at 3001 chars', minimalCard({ subtitle: 's'.repeat(3_001) }), false],
    [
      'text at 3000 chars',
      minimalCard({ blocks: [{ type: 'text', text: 't'.repeat(3_000) }] }),
      true
    ],
    [
      'text at 3001 chars',
      minimalCard({ blocks: [{ type: 'text', text: 't'.repeat(3_001) }] }),
      false
    ],
    [
      'fields at 10 items',
      minimalCard({
        blocks: [
          {
            type: 'fields',
            fields: Array.from({ length: 10 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }))
          }
        ]
      }),
      true
    ],
    [
      'fields at 11 items',
      minimalCard({
        blocks: [
          {
            type: 'fields',
            fields: Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }))
          }
        ]
      }),
      false
    ],
    [
      'field formatted length at 2000 (*label*\\nvalue)',
      minimalCard({
        blocks: [
          {
            type: 'fields',
            fields: [{ label: 'a'.repeat(10), value: 'b'.repeat(1_987) }]
          }
        ]
      }),
      true
    ],
    [
      'field formatted length at 2001 (*label*\\nvalue)',
      minimalCard({
        blocks: [
          {
            type: 'fields',
            fields: [{ label: 'a'.repeat(10), value: 'b'.repeat(1_988) }]
          }
        ]
      }),
      false
    ],
    [
      'table caption at 150 chars',
      minimalCard({
        blocks: [{ type: 'table', caption: 'c'.repeat(150), columns: ['A'], rows: [['1']] }]
      }),
      true
    ],
    [
      'table caption at 151 chars',
      minimalCard({
        blocks: [{ type: 'table', caption: 'c'.repeat(151), columns: ['A'], rows: [['1']] }]
      }),
      false
    ],
    [
      'table at 20 columns and 100 rows',
      minimalCard({
        blocks: [
          {
            type: 'table',
            caption: 'Big',
            columns: Array.from({ length: 20 }, (_, i) => `C${i}`),
            rows: Array.from({ length: 100 }, () => Array.from({ length: 20 }, () => 1))
          }
        ]
      }),
      true
    ],
    [
      'table at 21 columns',
      minimalCard({
        blocks: [
          {
            type: 'table',
            caption: 'Wide',
            columns: Array.from({ length: 21 }, (_, i) => `C${i}`),
            rows: [Array.from({ length: 21 }, () => 1)]
          }
        ]
      }),
      false
    ],
    [
      'table at 101 rows',
      minimalCard({
        blocks: [
          {
            type: 'table',
            caption: 'Tall',
            columns: ['A'],
            rows: Array.from({ length: 101 }, () => ['1'])
          }
        ]
      }),
      false
    ],
    [
      'table total chars at 10,000',
      minimalCard({
        blocks: [
          {
            type: 'table',
            caption: 'Exact',
            columns: ['H'.repeat(100)],
            rows: Array.from({ length: 99 }, () => ['x'.repeat(100)])
          }
        ]
      }),
      true
    ],
    [
      'table total chars at 10,001',
      minimalCard({
        blocks: [
          {
            type: 'table',
            caption: 'Over',
            columns: ['H'.repeat(101)],
            rows: Array.from({ length: 99 }, () => ['x'.repeat(100)])
          }
        ]
      }),
      false
    ],
    [
      'chart title and axis labels at 50 chars',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 't'.repeat(50),
            chart: {
              kind: 'line',
              categories: ['A'],
              series: [{ name: 'S', values: [1] }],
              xLabel: 'x'.repeat(50),
              yLabel: 'y'.repeat(50)
            }
          }
        ]
      }),
      true
    ],
    [
      'chart title at 51 chars',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 't'.repeat(51),
            chart: {
              kind: 'area',
              categories: ['A'],
              series: [{ name: 'S', values: [1] }]
            }
          }
        ]
      }),
      false
    ],
    [
      'chart xLabel at 51 chars',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Chart',
            chart: {
              kind: 'bar',
              categories: ['A'],
              series: [{ name: 'S', values: [1] }],
              xLabel: 'x'.repeat(51)
            }
          }
        ]
      }),
      false
    ],
    [
      'series chart at 20 categories and 12 series with 20-char names',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Max chart',
            chart: {
              kind: 'bar',
              categories: Array.from({ length: 20 }, (_, i) => `${'c'.repeat(18)}${String(i).padStart(2, '0')}`),
              series: Array.from({ length: 12 }, (_, i) => ({
                name: `${'s'.repeat(18)}${String(i).padStart(2, '0')}`,
                values: Array.from({ length: 20 }, (_, j) => j)
              }))
            }
          }
        ]
      }),
      true
    ],
    [
      'series chart at 21 categories',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Too many points',
            chart: {
              kind: 'bar',
              categories: Array.from({ length: 21 }, (_, i) => `C${i}`),
              series: [{ name: 'S', values: Array.from({ length: 21 }, (_, i) => i) }]
            }
          }
        ]
      }),
      false
    ],
    [
      'series chart at 13 series',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Too many series',
            chart: {
              kind: 'line',
              categories: ['A'],
              series: Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, values: [i] }))
            }
          }
        ]
      }),
      false
    ],
    [
      'category label at 21 chars',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Long category',
            chart: {
              kind: 'bar',
              categories: ['a'.repeat(21)],
              series: [{ name: 'S', values: [1] }]
            }
          }
        ]
      }),
      false
    ],
    [
      'pie chart at 12 segments',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Pie 12',
            chart: {
              kind: 'pie',
              segments: Array.from({ length: 12 }, (_, i) => ({ label: `P${i}`, value: i + 1 }))
            }
          }
        ]
      }),
      true
    ],
    [
      'pie chart at 13 segments',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Pie 13',
            chart: {
              kind: 'pie',
              segments: Array.from({ length: 13 }, (_, i) => ({ label: `P${i}`, value: i + 1 }))
            }
          }
        ]
      }),
      false
    ],
    [
      'pie chart with zero value',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'Pie zero',
            chart: { kind: 'pie', segments: [{ label: 'Zero', value: 0 }] }
          }
        ]
      }),
      false
    ],
    [
      'image with https URL and 2000-char alt',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://example.com/a.png', alt: 'a'.repeat(2_000) }]
      }),
      true
    ],
    [
      'image with http URL rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'http://example.com/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with loopback IP rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://127.0.0.1/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with localhost rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://localhost/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with trailing-dot localhost rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://localhost./a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with IPv4-mapped loopback IPv6 rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[::ffff:127.0.0.1]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with IPv4-mapped link-local IPv6 rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[::ffff:169.254.169.254]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with .internal metadata host rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://metadata.google.internal/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with benchmark 198.18.0.0/15 IP rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://198.18.0.1/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with site-local IPv6 fec0::1 rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[fec0::1]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with home.arpa rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://home.arpa/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with reserved IPv6 [::2] rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[::2]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with deprecated IPv4-compatible [::127.0.0.1] rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[::127.0.0.1]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with RFC 9637 documentation [3fff::1] rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[3fff::1]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with reserved .invalid host rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://asset.invalid/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with special-purpose IPv6 [2001:100::1] rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://[2001:100::1]/a.png', alt: 'Diagram' }]
      }),
      false
    ],
    [
      'image with uncompressed Teredo IPv6 rejected',
      minimalCard({
        blocks: [
          {
            type: 'image',
            url: 'https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/a.png',
            alt: 'Diagram'
          }
        ]
      }),
      false
    ],
    [
      'image with 2001-char alt rejected',
      minimalCard({
        blocks: [{ type: 'image', url: 'https://example.com/a.png', alt: 'a'.repeat(2_001) }]
      }),
      false
    ],
    [
      'links at 25 items with 75-char label',
      minimalCard({
        blocks: [
          {
            type: 'links',
            links: Array.from({ length: 25 }, (_, i) => ({
              label: i === 0 ? 'l'.repeat(75) : `Link ${i}`,
              url: `https://example.com/${i}`
            }))
          }
        ]
      }),
      true
    ],
    [
      'links at 26 items rejected',
      minimalCard({
        blocks: [
          {
            type: 'links',
            links: Array.from({ length: 26 }, (_, i) => ({
              label: `Link ${i}`,
              url: `https://example.com/${i}`
            }))
          }
        ]
      }),
      false
    ],
    [
      'link label at 76 chars rejected',
      minimalCard({
        blocks: [
          {
            type: 'links',
            links: [{ label: 'l'.repeat(76), url: 'https://example.com' }]
          }
        ]
      }),
      false
    ],
    [
      '50 compiled blocks (title + 49 blocks)',
      minimalCard({
        blocks: Array.from({ length: 49 }, () => ({ type: 'divider' as const }))
      }),
      true
    ],
    [
      '50 compiled blocks (title + subtitle + 48 blocks)',
      minimalCard({
        subtitle: 'Sub',
        blocks: Array.from({ length: 48 }, () => ({ type: 'divider' as const }))
      }),
      true
    ],
    [
      '51 compiled blocks (title + subtitle + 49 blocks)',
      minimalCard({
        subtitle: 'Sub',
        blocks: Array.from({ length: 49 }, () => ({ type: 'divider' as const }))
      }),
      false
    ],
    [
      '2 charts allowed',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'C1',
            chart: { kind: 'pie', segments: [{ label: 'A', value: 1 }] }
          },
          {
            type: 'chart',
            title: 'C2',
            chart: { kind: 'pie', segments: [{ label: 'B', value: 2 }] }
          }
        ]
      }),
      true
    ],
    [
      '3 charts rejected',
      minimalCard({
        blocks: [
          {
            type: 'chart',
            title: 'C1',
            chart: { kind: 'pie', segments: [{ label: 'A', value: 1 }] }
          },
          {
            type: 'chart',
            title: 'C2',
            chart: { kind: 'pie', segments: [{ label: 'B', value: 2 }] }
          },
          {
            type: 'chart',
            title: 'C3',
            chart: { kind: 'pie', segments: [{ label: 'C', value: 3 }] }
          }
        ]
      }),
      false
    ],
    [
      '2 tables rejected',
      minimalCard({
        blocks: [
          { type: 'table', caption: 'T1', columns: ['A'], rows: [['1']] },
          { type: 'table', caption: 'T2', columns: ['B'], rows: [['2']] }
        ]
      }),
      false
    ]
  ])('boundary check: %s', (_name, input, expectedOk) => {
    expect(validateSlackCard(input).ok).toBe(expectedOk)
  })

  it('rejects interactive button blocks, unknown block types, and unknown keys with actionable messages', () => {
    const buttonResult = validateSlackCard({
      title: 'Card',
      blocks: [{ type: 'button', label: 'Approve' }]
    })
    expect(buttonResult.ok).toBe(false)
    if (!buttonResult.ok) {
      expect(buttonResult.issues[0]).toBe("blocks[0].type: 'button' isn't a card block; use links")
    }

    const unknownBlock = validateSlackCard({
      title: 'Card',
      blocks: [{ type: 'canvas', id: '1' }]
    })
    expect(unknownBlock.ok).toBe(false)
    if (!unknownBlock.ok) {
      expect(unknownBlock.issues[0]).toContain("blocks[0].type: 'canvas' isn't a card block")
    }

    const extraKey = validateSlackCard({
      title: 'Card',
      extra: true,
      blocks: [{ type: 'divider' }]
    })
    expect(extraKey.ok).toBe(false)
    if (!extraKey.ok) {
      expect(extraKey.issues[0]).toContain("unknown field 'extra'")
    }
  })

  it('rejects whitespace-only strings, NaN/Infinity, ragged rows, duplicates, and mismatched series lengths', () => {
    const whitespace = validateSlackCard({
      title: '   ',
      blocks: [{ type: 'text', text: '\t\n' }]
    })
    expect(whitespace.ok).toBe(false)

    const nonFinite = validateSlackCard({
      title: 'Numbers',
      blocks: [
        { type: 'table', caption: 'T', columns: ['A'], rows: [[Number.NaN]] },
        {
          type: 'chart',
          title: 'C',
          chart: { kind: 'bar', categories: ['A'], series: [{ name: 'S', values: [Number.POSITIVE_INFINITY] }] }
        }
      ]
    })
    expect(nonFinite.ok).toBe(false)

    const crossField = validateSlackCard({
      title: 'Cross-field',
      blocks: [
        {
          type: 'table',
          caption: 'Ragged',
          columns: ['A', 'B'],
          rows: [['1', '2'], ['3']]
        },
        {
          type: 'chart',
          title: 'Dupes and mismatch',
          chart: {
            kind: 'bar',
            categories: ['Mon', 'Mon'],
            series: [
              { name: 'api', values: [1, 2, 3] },
              { name: 'api', values: [4, 5] }
            ]
          }
        },
        {
          type: 'chart',
          title: 'Pie dupes',
          chart: {
            kind: 'pie',
            segments: [
              { label: 'US', value: 1 },
              { label: 'US', value: 2 }
            ]
          }
        }
      ]
    })
    expect(crossField.ok).toBe(false)
    if (!crossField.ok) {
      expect(crossField.issues).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/blocks\[0\]\.rows\[1\]: 1 cells for 2 columns/),
          expect.stringMatching(/blocks\[1\]\.chart\.categories\[1\]: duplicate category "Mon"/),
          expect.stringMatching(/blocks\[1\]\.chart\.series\[0\]\.values: 3 values for 2 categories/),
          expect.stringMatching(/blocks\[1\]\.chart\.series\[1\]\.name: duplicate series name "api"/),
          expect.stringMatching(/blocks\[2\]\.chart\.segments\[1\]\.label: duplicate segment label "US"/)
        ])
      )
    }
  })

  it('rejects cards whose estimated fallback text exceeds 39,000 characters', () => {
    const result = validateSlackCard({
      title: 'Huge',
      blocks: Array.from({ length: 14 }, () => ({
        type: 'text' as const,
        text: 'x'.repeat(3_000)
      }))
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.includes('39000'))).toBe(true)
    }
  })

  it('caps reported issues at SLACK_CARD_LIMITS.maxIssues (20)', () => {
    const result = validateSlackCard({
      title: 'Many errors',
      blocks: Array.from({ length: 25 }, () => ({
        type: 'text',
        text: '   '
      }))
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues).toHaveLength(SLACK_CARD_LIMITS.maxIssues)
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
