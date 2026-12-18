import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TspStaticTree, type TspFixtureNode } from './TspStaticTree'
import { TSP_ELEMENTS } from './tsp-element-registry'
import { TSP_AGENTS_TREE, TSP_CHECKLIST_TREE } from './tsp-agent-fixture-trees'
import { TSP_TOOL_CALLS_TREE } from './tsp-transcript-fixture-trees'

const CONTROLS_TREE: TspFixtureNode = {
  id: 'controls',
  k: 'col',
  p: { gap: 'md' },
  c: [
    {
      id: 'tabs',
      k: 'tabs',
      p: {
        active: 'all',
        items: [
          { id: 'all', label: 'All', badge: '12' },
          { id: 'agents', label: 'Agents', icon: 'agent', badge: '3' },
          { id: 'jobs', label: 'Jobs', icon: 'clock', close: 'Close Jobs' }
        ]
      }
    },
    {
      id: 'seg',
      k: 'tabs',
      p: {
        variant: 'segmented',
        active: 'diff',
        items: [
          { id: 'diff', label: 'Diff' },
          { id: 'file', label: 'File' }
        ]
      }
    },
    {
      id: 'actions',
      k: 'row',
      p: { gap: 'sm', align: 'center' },
      c: [
        {
          id: 'b-primary',
          k: 'button',
          p: { text: 'Approve', variant: 'primary', keys: ['enter'] }
        },
        { id: 'b-default', k: 'button', p: { text: 'Request changes', icon: 'edit' } },
        { id: 'b-quiet', k: 'button', p: { text: 'Skip', variant: 'quiet', size: 'sm' } },
        { id: 'b-danger', k: 'button', p: { text: 'Discard', variant: 'danger', size: 'sm' } },
        { id: 'b-busy', k: 'button', p: { text: 'Saving', busy: true } },
        {
          id: 'split',
          k: 'buttons',
          p: { variant: 'split' },
          c: [
            { id: 'split.go', k: 'button', p: { text: 'Approve plan' } },
            {
              id: 'split.more',
              k: 'menu',
              p: {
                icon: 'chev',
                title: 'Approve options',
                items: [
                  { header: 'Approve and' },
                  { id: 'approve.keep', label: 'Keep context', keys: ['alt', 'enter'] },
                  {
                    id: 'approve.clear',
                    label: 'Clear context',
                    detail: 'Start fresh from the plan'
                  },
                  '-',
                  { id: 'prewalk', label: 'Prewalk', checked: true },
                  { id: 'reject', label: 'Reject plan', danger: true }
                ]
              }
            }
          ]
        },
        {
          id: 'toolbar',
          k: 'buttons',
          p: { variant: 'toolbar', size: 'sm', label: 'View' },
          c: [
            { id: 't1', k: 'button', p: { icon: 'eye', title: 'Preview', on: true } },
            { id: 't2', k: 'button', p: { icon: 'diff', title: 'Diff' } },
            {
              id: 't3',
              k: 'button',
              p: { icon: 'copy', title: 'Copy', disabled: 'Nothing to copy' }
            }
          ]
        }
      ]
    },
    {
      id: 'menu-text',
      k: 'menu',
      p: { text: 'Opus 5.5', caret: true, trigger: 'quiet', items: ['high', 'low'] }
    },
    {
      id: 'list',
      k: 'list',
      p: { selected: 'l2', max: { lines: 6 } },
      c: [
        {
          id: 'l1',
          k: 'item',
          p: { label: 'fleetlab/mathx.py', icon: 'file', value: '+4 −2', hint: ['M'] }
        },
        {
          id: 'l2',
          k: 'item',
          p: {
            label: [{ s: 'strong', t: 'tests/test_mathx.py' }],
            detail: [{ s: 'dim', t: 'from tests/test_math.py' }],
            icon: 'file-plus',
            value: '+4',
            hint: ['A']
          }
        },
        { id: 'l3', k: 'item', p: { label: 'README.md', icon: 'doc', disabled: true } }
      ]
    }
  ]
}

function tree(root: TspFixtureNode): () => React.JSX.Element {
  return () => (
    <div className="p-3">
      <TspStaticTree root={root} elements={TSP_ELEMENTS} />
    </div>
  )
}

export const toolCalls = defineFixture({ width: 760, render: tree(TSP_TOOL_CALLS_TREE) })
export const subagents = defineFixture({ width: 760, render: tree(TSP_AGENTS_TREE) })
export const checklist = defineFixture({
  width: 520,
  render: tree({
    id: 'todos',
    k: 'col',
    p: { gap: 'md' },
    c: [
      TSP_CHECKLIST_TREE,
      { id: 'hud', k: 'checklist', p: { ...TSP_CHECKLIST_TREE.p, mode: 'hud' } },
      {
        id: 'reminder',
        k: 'checklist',
        p: { ...TSP_CHECKLIST_TREE.p, mode: 'reminder', note: 'reminder 1/3' }
      }
    ]
  })
})
export const controls = defineFixture({ width: 760, render: tree(CONTROLS_TREE) })
export const menuOpen = defineFixture({
  width: 520,
  render: tree({
    id: 'wrap',
    k: 'col',
    p: {},
    c: [
      {
        id: 'm',
        k: 'menu',
        p: {
          text: 'Actions',
          caret: true,
          open: true,
          items: [
            { header: 'Session' },
            { id: 'copy', label: 'Copy reply', icon: 'copy', keys: ['ctrl', 'c'] },
            { id: 'retry', label: 'Retry turn', icon: 'refresh' },
            '-',
            { id: 'mode', label: 'Plan mode', radio: 'mode', checked: true },
            { id: 'del', label: 'Delete session', danger: true, disabled: 'Session is running' }
          ]
        }
      },
      { id: 'pad', k: 'spacer', p: { size: 'lg' } }
    ]
  })
})
