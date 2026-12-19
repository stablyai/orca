// Component-fixture trees for the composer dock, status line, pickers, prefs and toasts, shaped like omp 19.8 sends them.
import type { TspFixtureNode } from './TspStaticTree'

const COMPOSER = 'dock/composer/composer'

export function tspComposerDockTree(editor: Record<string, unknown>): TspFixtureNode {
  return {
    id: 'dock/composer',
    k: 'col',
    p: { transition: 'layout' },
    c: [
      {
        id: COMPOSER,
        k: 'col',
        p: { role: 'omp.editor' },
        c: [
          {
            id: `${COMPOSER}/context`,
            k: 'meter',
            p: {
              role: 'omp.composer.context',
              style: 'bar',
              value: 0.032491,
              thresholds: { warn: 0.15, bad: 0.5 },
              label: '3%',
              total: '1M',
              title: 'Context 3% used\n32K of 1M tokens\nAuto-compact at 69%',
              actions: { click: 'status.context' }
            }
          },
          {
            id: `${COMPOSER}/line`,
            k: 'row',
            p: { role: 'omp.composer.line', align: 'start', gap: 'sm' },
            c: [{ id: `${COMPOSER}/line/input`, k: 'editor', p: editor }]
          },
          {
            id: `${COMPOSER}/bar`,
            k: 'row',
            p: { role: 'omp.composer.bar', align: 'center', gap: 'sm' },
            c: [
              {
                id: `${COMPOSER}/bar/model`,
                k: 'row',
                p: {
                  role: 'omp.composer.model',
                  align: 'center',
                  gap: 'xs',
                  title: 'Switch model  Alt+P',
                  actions: { click: 'status.model' }
                },
                c: [
                  {
                    id: `${COMPOSER}/bar/model/effort`,
                    k: 'effort',
                    p: {
                      level: 'high',
                      role: 'omp.composer.model.effort',
                      levels: ['off', 'auto', 'low', 'medium', 'high', 'xhigh', 'max'],
                      actions: { click: 'thinking.cycle' }
                    }
                  },
                  {
                    id: `${COMPOSER}/bar/model/name`,
                    k: 'text',
                    p: { spans: [{ t: 'Opus 5.5', s: 'statusLineModel' }], wrap: 'none' }
                  },
                  { id: `${COMPOSER}/bar/model/chev`, k: 'icon', p: { name: 'chev' } }
                ]
              },
              {
                id: `${COMPOSER}/bar/extras`,
                k: 'status',
                p: { role: 'omp.composer.extras', transparent: true, grow: 1 },
                c: [
                  {
                    id: `${COMPOSER}/bar/extras/git`,
                    k: 'seg',
                    p: {
                      role: 'omp.composer.fact',
                      priority: 3,
                      icon: 'git',
                      spans: [
                        { t: 'main', s: 'statusLineGitClean' },
                        { t: ' +2', s: 'ins' }
                      ],
                      actions: { click: 'status.git' }
                    }
                  },
                  {
                    id: `${COMPOSER}/bar/extras/cache`,
                    k: 'seg',
                    p: {
                      role: 'omp.composer.cache',
                      side: 'right',
                      priority: 1,
                      icon: 'cache',
                      spans: [{ t: 'warm 4m', s: 'muted' }],
                      title: 'Prompt cache warm\nExpires in 4m'
                    }
                  }
                ]
              },
              {
                id: `${COMPOSER}/bar/usage`,
                k: 'text',
                p: {
                  role: 'omp.composer.usage',
                  text: '$0.42',
                  wrap: 'none',
                  title: 'Session cost $0.42',
                  actions: { click: 'status.cost' }
                }
              },
              {
                id: `${COMPOSER}/bar/send`,
                k: 'kbd',
                p: { role: 'omp.composer.send', keys: ['enter'], actions: { click: 'submit' } }
              }
            ]
          }
        ]
      }
    ]
  }
}

export const TSP_STATUS_LINE_TREE: TspFixtureNode = {
  id: 'dock/status',
  k: 'status',
  p: { role: 'omp.status' },
  c: [
    {
      id: 'dock/status/model',
      k: 'seg',
      p: {
        role: 'omp.status.model',
        priority: 9,
        icon: 'model',
        spans: [{ t: 'Opus 5.5', s: 'statusLineModel' }],
        actions: { click: 'status.model' }
      }
    },
    {
      id: 'dock/status/path',
      k: 'seg',
      p: {
        role: 'omp.status.path',
        priority: 8,
        icon: 'folder',
        min: { w: '12ch' },
        spans: [{ t: '~/src/orca' }]
      }
    },
    {
      id: 'dock/status/git',
      k: 'seg',
      p: {
        role: 'omp.status.git',
        priority: 7,
        icon: 'git',
        spans: [{ t: 'feat/tsp' }, { t: ' ●', s: 'warning' }]
      }
    },
    {
      id: 'dock/status/agents',
      k: 'seg',
      p: {
        role: 'omp.status.subagent-badge',
        side: 'right',
        priority: 0,
        icon: 'agents',
        spans: [{ t: '2' }],
        tone: 'pending'
      }
    },
    {
      id: 'dock/status/context',
      k: 'seg',
      p: {
        role: 'omp.status.context',
        side: 'right',
        priority: 5,
        icon: 'context',
        spans: [{ t: '32k/1M' }]
      }
    },
    {
      id: 'dock/status/cost',
      k: 'seg',
      p: {
        role: 'omp.status.cost',
        side: 'right',
        priority: 4,
        spans: [{ t: '$0.42' }],
        actions: { click: 'status.cost' }
      }
    }
  ]
}

const WELCOME_REPLY: TspFixtureNode = {
  id: 'main/reply',
  k: 'md',
  p: { text: 'Ready when you are. Ask about the code in `~/src/orca`, or pick a model below.' }
}

export function tspSurfaceTree(parts: {
  main?: readonly TspFixtureNode[]
  dock?: readonly TspFixtureNode[]
  layer?: readonly TspFixtureNode[]
}): TspFixtureNode {
  return {
    id: 's:1',
    k: 'col',
    c: [
      { id: 'main', k: 'col', c: [...(parts.main ?? [WELCOME_REPLY])] },
      { id: 'dock', k: 'col', c: [...(parts.dock ?? [])] },
      { id: 'layer', k: 'col', c: [...(parts.layer ?? [])] }
    ]
  }
}

export const TSP_EDITOR_FOCUS_ID = `${COMPOSER}/line/input`

export const TSP_COMPOSER_DOCK_TREE = tspSurfaceTree({
  dock: [
    tspComposerDockTree({
      text: 'Refactor the 😀 picker so rows stay in view\nand keep the caret visible',
      cursor: 40,
      anchor: 31,
      ghost: '',
      placeholder: 'What are we cooking?',
      sendable: true,
      maxLines: 18,
      decor: [{ from: 13, to: 15, s: 'code' }]
    }),
    TSP_STATUS_LINE_TREE
  ]
})

export const TSP_EMPTY_COMPOSER_TREE = tspSurfaceTree({
  dock: [
    tspComposerDockTree({
      text: 'git st',
      cursor: 6,
      ghost: 'atus',
      placeholder: 'What are we cooking?',
      maxLines: 18
    }),
    TSP_STATUS_LINE_TREE
  ],
  layer: [
    {
      id: 'layer/toast',
      k: 'toast',
      p: {
        role: 'omp.toast.status',
        tone: 'success',
        text: 'Session archived',
        sub: '42 messages · 3 tools',
        action: 'undo'
      }
    }
  ]
})
