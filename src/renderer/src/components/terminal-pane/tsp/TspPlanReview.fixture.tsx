// omp's plan review (a `doc` in a centered sheet), as captured from omp 19.8.2's `/plan-review` over TSP.
import { useMemo } from 'react'
import { fireEvent } from '@testing-library/react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TspSurfaceView } from './TspSurfaceView'
import { createStaticTspContext, openTspFixtureLink, type TspFixtureNode } from './TspStaticTree'
import { tspSurfaceTree } from './tsp-composer-fixture-trees'
import { TSP_ELEMENTS } from './tsp-element-registry'

const PLAN = `
## Goal

Ship a \`hello.txt\` file containing the word **hi**, and mention it in the README so new contributors find it.

## Steps

1. Create \`hello.txt\` at the repository root with the single line \`hi\`.
2. Add a *Greeting* section to \`README.md\` that links to [hello.txt](hello.txt).
3. Commit both files together with the message \`Add hello greeting\`.

## Verification

- \`cat hello.txt\` prints \`hi\`.
- The README renders the new section with a working link.

\`\`\`sh
test "$(cat hello.txt)" = hi
\`\`\`
`

const COMMENTS = [
  {
    id: 'a1',
    quote: 'mention it in the README',
    at: PLAN.indexOf('mention it in the README'),
    note: 'Only if the README has a Contributing section; otherwise skip it.'
  },
  {
    id: 'a2',
    quote: 'Commit both files together',
    at: PLAN.indexOf('Commit both files together'),
    note: 'Leave committing to me.'
  }
]

const n = (
  id: string,
  k: string,
  p: Record<string, unknown> = {},
  c?: TspFixtureNode[]
): TspFixtureNode => ({ id, k, p, c })

const hint = (id: string, label: string, keys?: string[]): TspFixtureNode =>
  n(id, 'row', { align: 'center', gap: 'xs' }, [
    ...(keys ? keys.map((key, i) => n(`${id}/k${i}`, 'kbd', { keys: [key] })) : []),
    n(`${id}/t`, 'text', { spans: [{ s: 'muted', t: label }] })
  ])

function planReviewTree(commented: boolean): TspFixtureNode {
  const root = 'layer/0/0'
  const doc = n(`${root}/body`, 'col', { role: 'omp.plan.body', grow: 1 }, [
    n(`${root}/body/doc`, 'doc', {
      role: 'omp.plan.doc',
      text: PLAN,
      edit: true,
      comment: true,
      comments: commented ? COMMENTS : []
    })
  ])
  // Contents show beside the plan until it has comments.
  const body = commented
    ? doc
    : n(`${root}/split`, 'row', { gap: 'lg', align: 'start' }, [
        n(`${root}/split/sidebar`, 'col', { max: { w: '32ch' }, shrink: 0 }, [
          n(
            `${root}/split/sidebar/toc`,
            'list',
            {
              role: 'omp.plan.toc',
              actions: { click: 'select', dblclick: 'activate' },
              selected: `${root}/split/sidebar/toc/h1`
            },
            ['Goal', 'Steps', 'Verification'].map((label, i) =>
              n(`${root}/split/sidebar/toc/h${i + 1}`, 'item', {
                label,
                role: 'omp.plan.toc.depth0'
              })
            )
          )
        ]),
        doc
      ])
  return tspSurfaceTree({
    layer: [
      n(
        'layer/0',
        'overlay',
        {
          anchor: 'center',
          size: 'lg',
          modal: true,
          role: 'omp.overlay.planReview',
          head: 'Add a hello.txt greeting'
        },
        [
          n(root, 'col', { gap: 'md' }, [
            body,
            n(`${root}/dock`, 'row', { role: 'omp.plan.dock', gap: 'sm', align: 'center' }, [
              n(`${root}/dock/approve`, 'buttons', { role: 'omp.plan.approve', variant: 'split' }, [
                n(`${root}/dock/approve/main`, 'button', {
                  text: commented ? 'Refine' : 'Approve',
                  variant: 'primary',
                  keys: ['enter'],
                  actions: { click: commented ? 'refine' : 'approve' }
                }),
                n(`${root}/dock/approve/more`, 'menu', {
                  trigger: 'primary',
                  icon: 'chev',
                  title: 'Approve options',
                  align: 'start',
                  items: [
                    {
                      id: 'execute',
                      label: 'Approve and execute',
                      detail: 'Start fresh with just the plan'
                    },
                    { id: 'keep', label: 'Approve and keep context', detail: '~25k / 200k' }
                  ]
                })
              ]),
              n(`${root}/dock/1`, 'spacer', { grow: 1 }),
              n(`${root}/dock/save`, 'button', {
                role: 'omp.btn',
                text: 'Save',
                actions: { click: 'save' }
              }),
              n(`${root}/dock/cancel`, 'button', {
                role: 'omp.btn',
                text: 'Cancel',
                keys: ['escape'],
                actions: { click: 'cancel' }
              })
            ]),
            n(`${root}/hints`, 'row', { role: 'omp.overlay.hints', gap: 'md', wrap: true }, [
              ...(commented ? [] : [hint(`${root}/hints/0`, 'section', ['up', 'down'])]),
              hint(`${root}/hints/2`, 'undo', ['u']),
              hint(`${root}/hints/3`, 'double-click to edit'),
              hint(`${root}/hints/4`, 'select text to comment')
            ])
          ])
        ]
      )
    ]
  })
}

function PlanReviewFrame({ commented }: { commented: boolean }): React.JSX.Element {
  const { session } = useMemo(
    () => createStaticTspContext(planReviewTree(commented), TSP_ELEMENTS, { focusId: null }),
    [commented]
  )
  return (
    <div className="native-chat-appearance flex h-[760px] flex-col overflow-hidden bg-chat-canvas">
      <TspSurfaceView
        session={session}
        surface={session.getSurfaces()[0]}
        openLink={openTspFixtureLink}
      />
    </div>
  )
}

function reader(frame: HTMLElement): HTMLElement {
  const element = frame.querySelector<HTMLElement>('[data-tsp-doc-reader]')
  if (!element) {
    throw new Error('plan review fixture: no doc reader')
  }
  return element
}

export const planReview = defineFixture({
  width: 1100,
  render: () => <PlanReviewFrame commented={false} />
})

export const planReviewCommented = defineFixture({
  width: 1100,
  render: () => <PlanReviewFrame commented />,
  interact: (frame) => {
    fireEvent.mouseEnter(frame.querySelector('[data-tsp-doc-comment="a2"]') ?? frame)
  }
})

/** A selection offering the Comment bubble, then the note being written. */
export const planReviewCommenting = defineFixture({
  width: 1100,
  render: () => <PlanReviewFrame commented />,
  interact: async (frame) => {
    const root = reader(frame)
    const words = [...root.querySelectorAll('li [data-word]')].filter(
      (word) => word.textContent === 'single' || word.textContent === 'line'
    )
    const range = frame.ownerDocument.createRange()
    range.setStartBefore(words[0])
    range.setEndAfter(words[1])
    frame.ownerDocument.getSelection()?.addRange(range)
    fireEvent.mouseUp(root)
    const settled = Promise.withResolvers<void>()
    setTimeout(settled.resolve, 50)
    await settled.promise
    const bubble = [...frame.querySelectorAll('button')].find((b) => b.textContent === 'Comment')
    bubble?.click()
  }
})

export const planReviewEditing = defineFixture({
  width: 1100,
  render: () => <PlanReviewFrame commented={false} />,
  interact: (frame) => {
    fireEvent.doubleClick(reader(frame))
  }
})
