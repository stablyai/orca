// Component-fixture trees for layer sheets: omp's model picker and its settings window.
import {
  TSP_STATUS_LINE_TREE,
  tspComposerDockTree,
  tspSurfaceTree
} from './tsp-composer-fixture-trees'
import type { TspFixtureNode } from './TspStaticTree'

const MODEL_ITEMS = [
  ['anthropic/claude-opus-5-5', 'Claude Opus 5.5', 'anthropic', '59', '98', 1_000_000, '$4·20'],
  ['google-ai-ultra/gemini-4-neon', 'Gemini 4 Neon', 'google', '62', '78', 1_048_576, '$3·15'],
  [
    'anthropic/claude-mythos-5-1',
    'Claude Mythos 5.1',
    'anthropic',
    undefined,
    undefined,
    1_000_000,
    '$10·50'
  ],
  ['openai-codex/gpt-6.3-astra', 'GPT-6.3 Astra', 'openai-codex', '64', '58', 400_000, '$3·12'],
  ['anthropic/claude-sonnet-5', 'Claude Sonnet 5', 'anthropic', '55', '120', 1_000_000, '$1·5'],
  [
    'amazon-bedrock/claude-opus-4-6',
    'Claude Opus 4.6',
    'amazon-bedrock',
    '52',
    '71',
    200_000,
    '$5·25'
  ]
] as const

export const TSP_MODEL_PICKER_TREE = tspSurfaceTree({
  dock: [
    tspComposerDockTree({ text: '', cursor: 0, placeholder: 'What are we cooking?', maxLines: 18 }),
    TSP_STATUS_LINE_TREE
  ],
  layer: [
    {
      id: 'layer/model-picker',
      k: 'overlay',
      p: { anchor: 'bottom', size: 'lg', role: 'omp.app.screen' },
      c: [
        {
          id: 'layer/model-picker/0',
          k: 'picker',
          p: {
            icon: 'cpu',
            noun: 'models',
            placeholder: 'Search, @ for roles…',
            query: 'cla',
            cursor: 3,
            search: 'list',
            density: 'snug',
            anchor: 'composer',
            layout: 'rows',
            preview: 'none',
            total: 297,
            scope: 'all',
            scopeStyle: 'rail',
            scopes: [
              {
                id: 'provider:anthropic',
                label: 'Anthropic',
                count: 21,
                mark: { icon: 'provider:anthropic', text: 'An' }
              },
              {
                id: 'provider:google',
                label: 'Google AI Ultra',
                count: 4,
                mark: { icon: 'provider:google', text: 'GA' }
              },
              {
                id: 'provider:openai-codex',
                label: 'OpenAI Codex',
                count: 9,
                mark: { icon: 'provider:openai-codex', text: 'OC' }
              }
            ],
            columns: [
              { id: 'int', head: 'Int', format: 'num', priority: 4 },
              { id: 'speed', head: 't/s', format: 'num', priority: 3 },
              { id: 'ctx', head: 'Ctx', format: 'num', priority: 1 },
              { id: 'price', head: '$/M', format: 'price', priority: 2 }
            ],
            items: MODEL_ITEMS.map(([id, label, provider, int, speed, ctx, price]) => ({
              id,
              label,
              mono: true,
              mark: { icon: `provider:${provider}`, text: label.slice(0, 2) },
              facts: { ctx, price, ...(int ? { int } : {}), ...(speed ? { speed } : {}) },
              title: id,
              ...(id === 'anthropic/claude-opus-5-5'
                ? {
                    chips: [
                      { text: 'default', on: true },
                      ...['smol', 'slow', 'tiny', 'memory', 'widget', 'judge'].map((text) => ({
                        text,
                        auto: true
                      }))
                    ]
                  }
                : {})
            })),
            hits: {
              'anthropic/claude-opus-5-5': [[0, 3]],
              'anthropic/claude-mythos-5-1': [[0, 3]]
            },
            order: [
              { group: 'recent', label: 'Recent', count: 3 },
              'anthropic/claude-opus-5-5',
              'google-ai-ultra/gemini-4-neon',
              'anthropic/claude-mythos-5-1',
              { group: 'rest', label: 'All', count: 291 },
              'openai-codex/gpt-6.3-astra',
              'anthropic/claude-sonnet-5',
              'amazon-bedrock/claude-opus-4-6'
            ],
            current: ['anthropic/claude-opus-5-5'],
            selected: 'google-ai-ultra/gemini-4-neon',
            actions: [
              { id: 'task', label: 'Task / Main', icon: 'users', head: true, keys: ['alt', 'p'] }
            ],
            level: {
              label: 'Thinking',
              icon: 'brain',
              detail: 'anthropic/claude-opus-5-5',
              value: 'high',
              steps: [
                { id: 'auto', label: 'Auto' },
                { id: 'off', label: 'Off' },
                { id: 'low', label: 'Low' },
                { id: 'medium', label: 'Med' },
                { id: 'high', label: 'High' },
                { id: 'xhigh', label: 'XHigh' },
                { id: 'max', label: 'Max' }
              ]
            }
          }
        }
      ]
    }
  ]
})

/** omp's settings window; `editing` opens a row's control the way the program does. */
export function tspPrefsTree(editing: Record<string, unknown> | null): TspFixtureNode {
  return tspSurfaceTree({
    layer: [
      {
        id: 'layer/settings',
        k: 'overlay',
        p: { size: 'full', role: 'omp.app.screen' },
        c: [
          {
            id: 'layer/settings/0',
            k: 'prefs',
            p: {
              title: 'omp settings',
              page: 'appearance',
              lead: 'Theme, composer, status line and how the transcript renders.',
              focus: editing ? 'composer.shape' : 'composer.tokenRate',
              editing,
              pages: [
                { id: 'appearance', label: 'Appearance', icon: 'appearance', changed: 7 },
                { id: 'model', label: 'Model', icon: 'model', changed: 3 },
                { id: 'interaction', label: 'Interaction', icon: 'interaction' },
                { id: 'context', label: 'Context', icon: 'context' },
                { id: 'tools', label: 'Tools', icon: 'tools', changed: 1 },
                { id: 'plugins', label: 'Installed', icon: 'plugins', group: 'Plugins' }
              ],
              sections: [
                {
                  id: 'composer',
                  title: 'Composer',
                  rows: [
                    {
                      id: 'composer.shape',
                      label: 'Composer Shape',
                      hint: 'Visual layout of the input editor and status line',
                      changed: true,
                      defaultLabel: 'Status Band (Default)',
                      control: {
                        k: 'choice',
                        style: 'menu',
                        value: 'box',
                        options: [
                          { value: 'band', label: 'Status Band (Default)' },
                          { value: 'box', label: 'Rounded Box' },
                          { value: 'claude', label: 'Claude Code' }
                        ]
                      }
                    },
                    {
                      id: 'composer.tokenRate',
                      label: 'Generation Rate',
                      hint: 'Show a live tok/s readout in the composer bar',
                      control: { k: 'switch', on: false }
                    },
                    {
                      id: 'composer.providerIcon',
                      label: 'Provider Icon',
                      control: { k: 'switch', on: true }
                    },
                    {
                      id: 'composer.bar',
                      label: 'Composer Bar',
                      hint: 'What the composer bar shows beside the model',
                      control: {
                        k: 'multi',
                        values: ['path', 'git'],
                        options: [
                          { value: 'mode', label: 'Mode' },
                          { value: 'path', label: 'Folder' },
                          { value: 'git', label: 'Branch' },
                          { value: 'pr', label: 'Pull request' }
                        ]
                      }
                    }
                  ]
                },
                {
                  id: 'display',
                  title: 'Display',
                  rows: [
                    {
                      id: 'tui.density',
                      label: 'Density',
                      control: {
                        k: 'choice',
                        value: 'cozy',
                        options: [
                          { value: 'cozy', label: 'Cozy' },
                          { value: 'compact', label: 'Compact' }
                        ]
                      }
                    },
                    {
                      id: 'tui.maxWidth',
                      label: 'Max Width',
                      hint: 'Columns the transcript wraps at',
                      control: {
                        k: 'number',
                        value: 120,
                        min: 60,
                        max: 200,
                        step: 10,
                        unit: 'cols'
                      }
                    },
                    {
                      id: 'tui.submitKeys',
                      label: 'Submit',
                      control: { k: 'keys', keys: [['enter'], ['ctrl', 'enter']] }
                    }
                  ]
                }
              ]
            },
            c: [
              {
                id: 'layer/settings/0/search',
                k: 'input',
                p: { role: 'omp.prefs.search', text: '', cursor: 0, placeholder: 'Search settings' }
              }
            ]
          }
        ]
      }
    ]
  })
}
