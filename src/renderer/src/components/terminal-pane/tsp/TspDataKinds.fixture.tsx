// Every layout, text and data kind Orca draws natively, with props shaped like omp's.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TSP_ELEMENTS } from './tsp-element-registry'
import { TspStaticTree, type TspFixtureNode } from './TspStaticTree'

const n = (
  id: string,
  k: string,
  p: Record<string, unknown> = {},
  c?: TspFixtureNode[]
): TspFixtureNode => ({ id, k, p, c })

const status = n('st', 'row', { gap: 'md', wrap: true }, [
  n('st.sp', 'spinner', {
    label: [{ t: 'autoresearch', s: 'accent' }, { t: ' running' }],
    tone: 'warning'
  }),
  n('st.sh', 'shimmer', { text: 'Thinking about the diff…' }),
  n('st.el', 'elapsed', { age: 65_000, format: 'short', stopped: 65_000 }),
  n('st.clock', 'elapsed', { age: 3_723_000, format: 'clock', stopped: 3_723_000 }),
  n('st.rate', 'rate', { value: 54.3, unit: 'tok/s' }),
  n('st.kbd', 'kbd', { keys: ['ctrl+c'] }),
  n('st.kbd2', 'kbd', { keys: ['enter'] }),
  n('st.b1', 'badge', { text: 'steered' }),
  n('st.b2', 'badge', { text: 'done', tone: 'success' }),
  n('st.b3', 'badge', { text: 'E429', tone: 'error' }),
  n('st.i1', 'icon', { name: 'branch' }),
  n('st.i2', 'icon', { name: 'provider:anthropic' }),
  n('st.i3', 'icon', { name: 'status.warning', tone: 'warning' })
])

const gauges = n('g', 'col', { gap: 'sm' }, [
  n('g.row', 'row', { gap: 'md', wrap: true }, [
    n('g.ctx', 'meter', {
      value: 0.34,
      label: '34%',
      total: '200K',
      marks: [{ at: 0.66, title: 'Compaction' }]
    }),
    n('g.parts', 'meter', {
      value: 1,
      size: 'lg',
      parts: [
        { value: 0.4, label: 'Opus' },
        { value: 0.25, label: 'Sonnet' },
        { value: 0.1, label: 'Haiku', hatch: true }
      ]
    }),
    n('g.ring', 'meter', {
      value: 0.7,
      style: 'ring',
      size: 'sm',
      thresholds: { warn: 0.6, bad: 0.9 }
    }),
    n('g.blocks', 'meter', { value: 0.6, style: 'blocks', steps: 5 }),
    n('g.wave', 'meter', {
      value: null,
      style: 'wave',
      peaks: [0.2, 0.5, 0.9, 0.6, 0.3, 0.7, 0.4, 0.2]
    }),
    n('g.e1', 'effort', { level: 'medium' }),
    n('g.e2', 'effort', { level: 'high' }),
    n('g.e3', 'effort', { level: 'auto' }),
    n('g.e4', 'effort', { level: 'max' })
  ]),
  n('g.prog', 'progress', { value: 0.42, label: '5/12' }),
  n('g.spark', 'chart', {
    kind: 'spark',
    size: 'sm',
    series: [3, 5, 4, 8, 6, 9, 12, 10, 14].map((value) => ({ value })),
    summary: 'tok/s over the last 9 turns'
  }),
  n('g.bars', 'chart', {
    kind: 'bars',
    size: 'md',
    series: [2, 4, 3, 7, 5, 6, 9, 4, 3, 8].map((value) => ({ value }))
  }),
  n('g.heat', 'chart', {
    kind: 'heatmap',
    size: 'sm',
    rows: ['Mon', '', 'Wed'],
    cells: [
      [0, 0.25, 0.5, 0.75, 1, null, 0.1],
      [0.3, 0.6, 0.1, 0, 0.9, 0.4, 0.2],
      [1, 0.8, 0.2, null, 0.5, 0.3, 0.7]
    ]
  })
])

const data = n('d', 'col', { gap: 'md' }, [
  n('d.kv', 'kv', {
    layout: 'grid',
    items: [
      { k: 'Model', v: 'Opus 5.5' },
      {
        k: 'Context',
        v: [
          { t: '68K', s: 'num' },
          { t: ' / 200K', s: 'muted' }
        ]
      },
      { k: 'Cost', v: '$0.42' }
    ]
  }),
  n('d.table', 'table', {
    cols: [
      { id: 'run', head: 'Run' },
      { id: 'score', head: 'Score', align: 'end' },
      { id: 'note', head: 'Note', truncate: 'end' }
    ],
    rows: [
      { id: 'r1', cells: { run: 'baseline', score: '0.812', note: 'default prompt' } },
      {
        id: 'r2',
        cells: {
          run: 'tuned',
          score: [{ t: '0.874', s: 'success' }],
          note: 'shorter system prompt and fewer tools'
        }
      }
    ]
  }),
  n('d.tree', 'tree', {
    nodes: [
      {
        id: 'src',
        label: 'src',
        icon: 'folder',
        open: true,
        children: [
          { id: 'a', label: 'total.py', icon: 'file' },
          {
            id: 'tests',
            label: 'tests',
            icon: 'folder',
            children: [{ id: 't', label: 'test_total.py' }]
          }
        ]
      }
    ]
  }),
  n('d.json', 'json', {
    value: {
      tool: 'edit',
      path: 'total.py',
      ok: true,
      lines: 3,
      ops: [
        { op: 'replace', at: 2 },
        { op: 'insert', at: 3, text: 'cleaned = [v for v in values if v is not None]' }
      ]
    },
    open: 1
  }),
  n('d.code', 'code', {
    text: 'export function total(values: number[]): number {\n  return values.reduce((a, b) => a + b, 0)\n}\n',
    lang: 'typescript',
    numbers: true,
    start: 10,
    marks: [{ line: 11, tone: 'warning' }]
  }),
  n('d.codeWrap', 'code', {
    text: 'const message = "a long line that wraps inside the pane so its number has to stay on its first row"\nconsole.log(message)\n',
    lang: 'typescript',
    numbers: true,
    wrap: true,
    marks: [{ line: 2, tone: 'warning' }]
  }),
  n('d.ansi', 'ansi', {
    text: '\u001b[32m✓\u001b[0m 12 passed \u001b[2m(1.2s)\u001b[0m\n\u001b[31m✗\u001b[0m 1 failed: \u001b[1mtest_none\u001b[0m'
  }),
  n('d.math', 'math', { text: 'E = mc^2', display: true }),
  n('d.rule', 'rule', { label: 'Earlier' }),
  n(
    'd.card',
    'card',
    {
      head: 'Read 3 files',
      icon: 'file',
      meta: '120 lines',
      status: 'done',
      collapsible: true,
      collapsed: false
    },
    [
      n('d.card.t', 'text', {
        spans: [
          { t: 'src/total.py', s: 'path' },
          { t: ' · ' },
          { t: 'tests/test_total.py', s: 'path' }
        ]
      })
    ]
  ),
  n('d.card2', 'card', {
    head: 'Running checks',
    status: 'running',
    collapsible: true,
    collapsed: true
  })
])

const frame = (root: TspFixtureNode): React.JSX.Element => (
  <div className="native-chat-appearance px-4 py-3 text-sm">
    <TspStaticTree root={root} elements={TSP_ELEMENTS} />
  </div>
)

export const statusAndGauges = defineFixture({
  width: 560,
  render: () => frame(n('root', 'col', { gap: 'lg' }, [status, gauges]))
})
export const dataBlocks = defineFixture({
  width: 560,
  render: () => frame(data),
  // KaTeX loads on demand after the first paint.
  interact: () => new Promise((resolve) => setTimeout(resolve, 1500))
})
