import { useMemo } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TspSurfaceView } from './TspSurfaceView'
import { createStaticTspContext, openTspFixtureLink, type TspFixtureNode } from './TspStaticTree'
import {
  TSP_COMPOSER_DOCK_TREE,
  TSP_EDITOR_FOCUS_ID,
  TSP_EMPTY_COMPOSER_TREE,
  TSP_STATUS_LINE_TREE,
  tspComposerDockTree,
  tspSurfaceTree
} from './tsp-composer-fixture-trees'
import { TSP_ELEMENTS } from './tsp-element-registry'
import { TSP_MODEL_PICKER_TREE, tspPrefsTree } from './tsp-sheet-fixture-trees'

const DIALOG_TREE = tspSurfaceTree({
  layer: [
    {
      id: 'layer/sheet',
      k: 'overlay',
      p: {
        role: 'omp.overlay.mcpAdd',
        head: 'Add MCP server',
        meta: 'step 2 of 3',
        anchor: 'center',
        size: 'md',
        modal: true,
        end: 'layer/sheet/esc',
        foot: 'layer/sheet/foot'
      },
      c: [
        { id: 'layer/sheet/esc', k: 'kbd', p: { keys: ['escape'] } },
        {
          id: 'layer/sheet/body',
          k: 'col',
          p: { gap: 'sm' },
          c: [
            { id: 'layer/sheet/label', k: 'text', p: { text: 'Server URL' } },
            {
              id: 'layer/sheet/url',
              k: 'input',
              p: { text: 'https://mcp.linear.app/sse', cursor: 26, prompt: '› ' }
            },
            {
              id: 'layer/sheet/hint',
              k: 'text',
              p: { spans: [{ t: 'OAuth opens in your browser after you continue.', s: 'muted' }] }
            }
          ]
        },
        {
          id: 'layer/sheet/foot',
          k: 'text',
          p: {
            spans: [
              { t: 'Enter', s: 'key' },
              { t: ' continue  ·  ', s: 'muted' },
              { t: 'Esc', s: 'key' },
              { t: ' back', s: 'muted' }
            ]
          }
        }
      ]
    }
  ]
})

const COMPLETION_TREE = tspSurfaceTree({
  dock: [
    tspComposerDockTree({ text: 'Review it, then /mo', cursor: 19, maxLines: 18 }),
    TSP_STATUS_LINE_TREE
  ],
  layer: [
    {
      id: 'layer/complete',
      k: 'overlay',
      p: { role: 'omp.autocomplete', anchor: { caret: TSP_EDITOR_FOCUS_ID } },
      c: [
        {
          id: 'layer/complete/list',
          k: 'list',
          p: { role: 'omp.select', selected: 'layer/complete/model' },
          c: [
            {
              id: 'layer/complete/model',
              k: 'item',
              p: {
                icon: 'cpu',
                label: [{ t: '/mo', s: 'mark' }, { t: 'del' }],
                detail: 'Switch model for this session',
                value: 'anthropic/claude-opus-5-5'
              }
            },
            {
              id: 'layer/complete/exit',
              k: 'item',
              p: { label: 'exit', detail: 'Exit the application' }
            },
            {
              id: 'layer/complete/move',
              k: 'item',
              p: {
                icon: 'folder',
                label: [{ t: '/mo', s: 'mark' }, { t: 've' }],
                detail:
                  'Move the session to another folder, keeping its history, tools and every open agent attached to it'
              }
            }
          ]
        }
      ]
    }
  ]
})

/** A whole surface (main, dock, layer) at a pane's size, drawn the way the terminal cover draws it. */
function SurfaceFrame({
  root,
  focusId,
  height
}: {
  root: TspFixtureNode
  focusId: string | null
  height: number
}): React.JSX.Element {
  const { session } = useMemo(
    () => createStaticTspContext(root, TSP_ELEMENTS, { focusId }),
    [root, focusId]
  )
  return (
    <div
      className="native-chat-appearance flex flex-col overflow-hidden bg-chat-canvas"
      style={{ height }}
    >
      <TspSurfaceView
        session={session}
        surface={session.getSurfaces()[0]}
        openLink={openTspFixtureLink}
      />
    </div>
  )
}

export const composerDock = defineFixture({
  width: 760,
  render: () => (
    <SurfaceFrame root={TSP_COMPOSER_DOCK_TREE} focusId={TSP_EDITOR_FOCUS_ID} height={320} />
  )
})

export const composerGhostAndToast = defineFixture({
  width: 760,
  render: () => (
    <SurfaceFrame root={TSP_EMPTY_COMPOSER_TREE} focusId={TSP_EDITOR_FOCUS_ID} height={320} />
  )
})

export const modelPicker = defineFixture({
  width: 860,
  render: () => <SurfaceFrame root={TSP_MODEL_PICKER_TREE} focusId={null} height={620} />
})

export const modelPickerNarrow = defineFixture({
  width: 560,
  render: () => <SurfaceFrame root={TSP_MODEL_PICKER_TREE} focusId={null} height={560} />
})

export const prefsSheet = defineFixture({
  width: 980,
  render: () => <SurfaceFrame root={tspPrefsTree(null)} focusId={null} height={640} />
})

export const prefsMenuOpen = defineFixture({
  width: 980,
  render: () => (
    <SurfaceFrame
      root={tspPrefsTree({ row: 'composer.shape', option: 'claude' })}
      focusId={null}
      height={640}
    />
  )
})

export const caretCompletion = defineFixture({
  width: 760,
  render: () => <SurfaceFrame root={COMPLETION_TREE} focusId={TSP_EDITOR_FOCUS_ID} height={360} />
})

export const dialogOverlay = defineFixture({
  width: 760,
  render: () => <SurfaceFrame root={DIALOG_TREE} focusId="layer/sheet/url" height={420} />
})
