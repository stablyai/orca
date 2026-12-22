// omp transcript trees (shapes captured from omp 19.8's native document) for fixtures and element tests.
import type { TspFixtureNode } from './TspStaticTree'

const PYTEST_TAIL = [
  'tests/test_mathx.py::test_mean PASSED',
  'tests/test_mathx.py::test_median_odd PASSED',
  'tests/test_mathx.py::test_median_even FAILED',
  '',
  '=================================== FAILURES ===================================',
  '_______________________________ test_median_even _______________________________',
  '    def test_median_even():',
  '>       assert median([4, 1, 3, 2]) == 2.5',
  'E       assert 3 == 2.5',
  'E        +  where 3 = median([4, 1, 3, 2])',
  '',
  '\u001b[31m========================= 1 failed, 10 passed in 0.04s =========================\u001b[0m'
].join('\n')

function bashRun(id: string, command: string, output: string, state: string): TspFixtureNode[] {
  return [
    {
      id: `${id}.run`,
      k: 'col',
      p: { gap: 'none', role: 'omp.run' },
      c: [
        {
          id: `${id}.in`,
          k: 'shell',
          p: {
            lang: 'bash',
            role: 'omp.tool.bash.command',
            preview: { lines: 6 },
            presentation: {
              executing: state === 'Running',
              running: state === 'Running',
              output,
              rows: [
                {
                  id: `${id}.row`,
                  depth: 0,
                  role: 'stmt',
                  active: state === 'Running',
                  state: state === 'Running' ? undefined : state === 'Done' ? 'ok' : 'fail',
                  effects: [],
                  segments: [{ text: command, style: 'cmd' }]
                }
              ]
            }
          }
        },
        {
          id: `${id}.out`,
          k: 'ansi',
          p: { follow: true, preview: { lines: 10 }, role: 'omp.tool.bash.output', text: output }
        },
        {
          id: `${id}.foot`,
          k: 'row',
          p: { align: 'center', gap: 'sm', role: 'omp.run.foot' },
          c: [{ id: `${id}.state`, k: 'text', p: { role: 'omp.run.state', spans: [{ t: state }] } }]
        }
      ]
    }
  ]
}

export const TSP_TOOL_CALLS_TREE: TspFixtureNode = {
  id: 'main',
  k: 'col',
  p: { gap: 'sm' },
  c: [
    {
      id: 'read-skill',
      k: 'tool',
      p: {
        name: 'read',
        title: 'Read',
        target: 'skill://agent-fleet',
        targetKind: 'path',
        status: 'done',
        frame: 'inline',
        collapsible: true,
        collapsed: true,
        preview: 'none',
        intent: 'Reading agent-fleet skill',
        took: 12
      },
      c: [
        {
          id: 'read-skill.md',
          k: 'md',
          p: { text: '# Agent fleet\nRun several work items in parallel.' }
        }
      ]
    },
    {
      id: 'read-spec',
      k: 'tool',
      p: {
        name: 'read',
        title: 'Read',
        target: '~/.local/state/agent-fleet/dag/specs/median-fix.md',
        targetKind: 'path',
        status: 'done',
        frame: 'inline',
        collapsible: false
      }
    },
    {
      id: 'bash-ls',
      k: 'tool',
      p: {
        name: 'bash',
        title: 'Bash',
        target: 'Listing directory',
        targetKind: 'text',
        command: 'ls',
        status: 'done',
        took: 87,
        frame: 'inline',
        collapsible: true,
        collapsed: true,
        preview: 'children'
      },
      c: bashRun('bash-ls', 'ls', 'CLAUDE.md\nREADME.md\npackage.json\nsrc', 'Done')
    },
    {
      id: 'bash-running',
      k: 'tool',
      p: {
        name: 'bash',
        title: 'Bash',
        target: 'python3 -m pytest tests -q',
        targetKind: 'command',
        command: 'python3 -m pytest tests -q',
        status: 'running',
        age: 4200,
        intent: 'Running suite before fix',
        frame: 'inline',
        collapsible: true,
        collapsed: false,
        preview: 'children'
      },
      c: bashRun(
        'bash-running',
        'python3 -m pytest tests -q',
        PYTEST_TAIL.split('\n').slice(0, 3).join('\n'),
        'Running'
      )
    },
    {
      id: 'bash-failed',
      k: 'tool',
      p: {
        name: 'bash',
        title: 'Bash',
        target: 'Running suite after fix',
        targetKind: 'text',
        command: 'python3 -m pytest tests -q 2>&1 | tail -12',
        status: 'done',
        exit: 1,
        took: 1870,
        frame: 'inline',
        collapsible: true,
        collapsed: true,
        preview: { tail: 6 }
      },
      c: bashRun('bash-failed', 'python3 -m pytest tests -q 2>&1 | tail -12', PYTEST_TAIL, 'Exit 1')
    },
    {
      id: 'edit-test',
      k: 'tool',
      p: {
        name: 'edit',
        title: 'Edit',
        target: '~/orca/workspaces/fleetlab/dag-median-fix/fleetlab/mathx.py:7',
        targetKind: 'path',
        meta: ['+4 −2'],
        status: 'done',
        took: 51,
        frame: 'card',
        collapsible: true,
        collapsed: true,
        preview: { lines: 10 }
      },
      c: [
        {
          id: 'edit-test.diff',
          k: 'diff',
          p: {
            path: 'fleetlab/mathx.py',
            hunks: [
              {
                oldStart: 7,
                newStart: 7,
                lines: [
                  ' def median(xs):',
                  '-    # BUG: wrong for even-length input (returns the upper middle).',
                  '     s = sorted(xs)',
                  '-    return s[len(s) // 2]',
                  '+    mid = len(s) // 2',
                  '+    if len(s) % 2:',
                  '+        return s[mid]',
                  '+    return (s[mid - 1] + s[mid]) / 2'
                ]
              }
            ]
          }
        }
      ]
    },
    {
      id: 'edit-error',
      k: 'tool',
      p: {
        name: 'edit',
        title: 'Edit',
        target: 'fleetlab/mathx.py',
        targetKind: 'path',
        status: 'error',
        tone: 'error',
        took: 8,
        frame: 'card',
        collapsible: true,
        collapsed: false,
        preview: { lines: 10 }
      },
      c: [
        {
          id: 'edit-error.text',
          k: 'text',
          p: {
            role: 'omp.tool.error',
            spans: [
              {
                s: 'error',
                t: 'Edit rejected for fleetlab/mathx.py: hash #0000 is not from this session.'
              }
            ]
          }
        }
      ]
    },
    {
      id: 'bash-ask',
      k: 'tool',
      p: {
        name: 'bash',
        title: 'Bash',
        target: 'git push --force-with-lease origin dag-median-fix',
        targetKind: 'command',
        command: 'git push --force-with-lease origin dag-median-fix',
        status: 'ask',
        frame: 'card',
        confirm: 'scopes',
        ask: {
          text: 'omp wants to force-push to a shared branch.',
          always: 'Always allow',
          scopes: [
            { id: 'command', label: 'This command' },
            { id: 'prefix', label: 'git push *' },
            { id: 'tool', label: 'Any bash' }
          ],
          scope: 'command'
        }
      }
    },
    {
      id: 'wait-audit',
      k: 'tool',
      p: {
        name: 'wait',
        title: [
          { s: 'toolTitle strong', t: '1 job settled' },
          { s: 'success', t: ' 1 done' }
        ],
        badges: [{ text: 'background', tone: 'info' }],
        status: 'done',
        took: 4191,
        frame: 'card',
        collapsible: true,
        collapsed: true,
        preview: 'none'
      }
    }
  ]
}
