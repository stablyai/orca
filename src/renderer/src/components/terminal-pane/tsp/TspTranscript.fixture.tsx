// omp transcript excerpts (shapes captured from omp 19.8.2's debug `doc`) drawn through the TSP elements.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TSP_ELEMENTS } from './tsp-element-registry'
import { TspStaticTree, type TspFixtureNode } from './TspStaticTree'

const REPLY = `## Sample Output

The helper is **simple**: it calls \`sum()\` on a list.

| Name | Value |
|------|-------|
| alpha | 1 |
| beta | 2 |

\`\`\`python
def total(values):
    result = sum(values)
    print(result)
    return result
\`\`\`

- Short
- Typed
- Tested`

const DIFF = `@@ -1,5 +1,6 @@
 def total(values):
-    result = sum(values)
+    cleaned = [v for v in values if v is not None]
+    result = sum(cleaned)
     print(result)
     return result
`

const welcome: TspFixtureNode = {
  id: 'w',
  k: 'col',
  p: { role: 'omp.welcome.block' },
  c: [
    { id: 'w.s', k: 'spacer', p: { size: 'sm' } },
    {
      id: 'w.card',
      k: 'card',
      p: { role: 'omp.welcome' },
      c: [
        {
          id: 'w.lockup',
          k: 'row',
          p: { align: 'center', gap: 'md', role: 'omp.welcome.lockup' },
          c: [
            {
              id: 'w.logo',
              k: 'image',
              p: { alt: 'omp', builtin: 'omp', role: 'omp.welcome.logo', w: 128 }
            },
            {
              id: 'w.mark',
              k: 'col',
              p: { role: 'omp.welcome.mark' },
              c: [
                {
                  id: 'w.word',
                  k: 'text',
                  p: {
                    role: 'omp.welcome.wordmark',
                    spans: [{ s: 'strong', t: 'omp' }],
                    wrap: 'none'
                  }
                },
                {
                  id: 'w.ver',
                  k: 'text',
                  p: {
                    role: 'omp.welcome.version',
                    spans: [{ s: 'dim mono', t: 'v19.8.2' }],
                    wrap: 'none'
                  }
                }
              ]
            }
          ]
        },
        {
          id: 'w.tip',
          k: 'row',
          p: { align: 'start', gap: 'sm', role: 'omp.welcome.tip' },
          c: [
            { id: 'w.tip.i', k: 'icon', p: { name: 'lightbulb', role: 'omp.welcome.tip-icon' } },
            {
              id: 'w.tip.t',
              k: 'text',
              p: {
                role: 'omp.welcome.tip-text',
                spans: [
                  { t: 'Press' },
                  { t: '\u{f0636}', s: 'icon' },
                  { t: '\u{f0312}', s: 'icon' },
                  { t: 'to cycle through reasoning effort levels' }
                ],
                wrap: 'word'
              }
            }
          ]
        }
      ]
    }
  ]
}

const notice: TspFixtureNode = {
  id: 'n',
  k: 'col',
  p: { role: 'omp.block' },
  c: [
    {
      id: 'n.row',
      k: 'row',
      p: { align: 'start', gap: 'sm', role: 'omp.notice.info', tone: 'info' },
      c: [
        { id: 'n.i', k: 'icon', p: { name: 'info' } },
        {
          id: 'n.t',
          k: 'text',
          p: {
            grow: 1,
            shrink: 1,
            spans: [
              {
                t: 'MCP finished with failures. Connected: notion, granola, linear. Failed: flywheel [config: ~/.omp/agent/mcp.json]: HTTP 401: {"error": "invalid_token"}; overleaf [config: ~/.omp/agent/mcp.json]: spawnRaw ~/.config/overleaf-mcp/run.sh: No such file or directory (os error 2); fantastical [config: ~/.omp/agent/mcp.json]: spawnRaw ~/.omp/agent/mcp-bin/fantastical-mcp: No such file or directory (os error 2)'
              }
            ],
            wrap: 'word'
          }
        }
      ]
    }
  ]
}

const prompt: TspFixtureNode = {
  id: 'u',
  k: 'col',
  p: { role: 'omp.block' },
  c: [
    {
      id: 'u.card',
      k: 'card',
      p: { role: 'omp.user', tone: 'user' },
      c: [
        {
          id: 'u.tools',
          k: 'row',
          p: { align: 'center', gap: 'xs', role: 'omp.user.tools' },
          c: [
            {
              id: 'u.copy',
              k: 'icon',
              p: {
                actions: { click: 'copy-message' },
                aria: 'Copy message',
                name: 'copy',
                title: 'Copy message'
              }
            },
            {
              id: 'u.edit',
              k: 'icon',
              p: {
                actions: { click: 'edit-turn' },
                aria: 'Edit & resend',
                name: 'edit',
                title: 'Edit & resend'
              }
            },
            { id: 'u.dot', k: 'text', p: { text: '·' } },
            {
              id: 'u.time',
              k: 'text',
              p: { role: 'omp.user.time', spans: [{ s: 'dim mono', t: '08:51 AM' }] }
            }
          ]
        },
        {
          id: 'u.md',
          k: 'md',
          p: { text: 'Make `total()` skip `None` values, then show me the diff.' }
        }
      ]
    }
  ]
}

const reply: TspFixtureNode = {
  id: 'a',
  k: 'col',
  p: { role: 'omp.block' },
  c: [
    {
      id: 'a.col',
      k: 'col',
      p: { role: 'omp.assistant', gap: 'sm' },
      c: [
        {
          id: 'a.think',
          k: 'section',
          p: {
            role: 'omp.thinking',
            head: 'Thought',
            collapsible: true,
            collapsed: true,
            took: 2400
          },
          c: [{ id: 'a.think.md', k: 'md', p: { text: 'Filter out None first.' } }]
        },
        { id: 'a.md', k: 'md', p: { text: REPLY, stream: true } },
        { id: 'a.diff', k: 'diff', p: { text: DIFF, path: 'total.py' } },
        {
          id: 'a.usage',
          k: 'row',
          p: { align: 'center', gap: 'xs', role: 'omp.turn.usage' },
          c: [
            {
              id: 'a.u.copy',
              k: 'icon',
              p: { actions: { click: 'copy-answer' }, aria: 'Copy answer', name: 'copy' }
            },
            { id: 'a.u.dot', k: 'text', p: { text: '·' } },
            { id: 'a.u.text', k: 'text', p: { text: '2.0s · 12K tok · $0.10 this turn' } },
            { id: 'a.u.dot2', k: 'text', p: { text: '·' } },
            { id: 'a.u.rate', k: 'rate', p: { unit: 'tok/s', value: 54.3 } }
          ]
        }
      ]
    }
  ]
}

const transcript: TspFixtureNode = {
  id: 'main',
  k: 'col',
  p: { gap: 'none' },
  c: [welcome, notice, prompt, reply]
}

const frame = (root: TspFixtureNode): React.JSX.Element => (
  <div className="native-chat-appearance px-4 py-2 text-sm">
    <TspStaticTree root={root} elements={TSP_ELEMENTS} />
  </div>
)

export const transcriptExcerpt = defineFixture({ width: 640, render: () => frame(transcript) })
export const transcriptNarrow = defineFixture({ width: 360, render: () => frame(transcript) })
