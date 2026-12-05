import React from 'react'
import { describe, expect, it } from 'vitest'
import type { CardTemplateNode } from '../../../../../../shared/workspace-cards/card-template-schema'
import { compileCardTemplate, type CardElementRegistry } from './card-template-compiler'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from './default-workspace-card'

type Drawn = { el: string; props: Readonly<Record<string, unknown>>; children: unknown[] }

// Every element the template names draws as a marker element, so the test reads the tree it lays out.
function recordingRegistry(): CardElementRegistry<null> {
  const props = new Map<string, Set<string>>()
  const visit = (node: CardTemplateNode): void => {
    const names = props.get(node.el) ?? new Set<string>()
    Object.keys(node.props ?? {}).forEach((name) => names.add(name))
    props.set(node.el, names)
    node.children?.forEach(visit)
  }
  Object.values(DEFAULT_WORKSPACE_CARD_TEMPLATE.defs ?? {}).forEach(visit)
  visit(DEFAULT_WORKSPACE_CARD_TEMPLATE.root)
  return Object.fromEntries(
    [...props].map(([el, names]) => [
      el,
      {
        kind: 'inline' as const,
        props: [...names],
        render: (resolved: Readonly<Record<string, unknown>>, children: React.ReactNode[]) =>
          React.createElement('drawn-element', { el, drawnProps: resolved }, ...children)
      }
    ])
  )
}

type DrawnElementProps = {
  el: string
  drawnProps: Readonly<Record<string, unknown>>
  children?: React.ReactNode
}

function isDrawn(node: unknown): node is React.ReactElement<DrawnElementProps> {
  return React.isValidElement<DrawnElementProps>(node) && node.type === 'drawn-element'
}

/** Each drawn element with the elements it sits inside. */
function flatten(node: unknown, ancestors: Drawn[] = []): { node: Drawn; ancestors: Drawn[] }[] {
  if (!isDrawn(node)) {
    return []
  }
  const drawn: Drawn = {
    el: node.props.el,
    props: node.props.drawnProps,
    children: React.Children.toArray(node.props.children)
  }
  return [
    { node: drawn, ancestors },
    ...drawn.children.flatMap((child) => flatten(child, [...ancestors, drawn]))
  ]
}

const opensHoverCard = (node: Drawn): boolean =>
  node.el === 'DetailsHover' || (node.el === 'Indicators' && node.props.hover === 'meta')

const compiled = compileCardTemplate(DEFAULT_WORKSPACE_CARD_TEMPLATE, recordingRegistry())
const allShown = Object.fromEntries(
  ['status', 'branch', 'issue', 'linearIssue', 'jiraIssue', 'pr', 'comment', 'ports'].map((key) => [
    key,
    true
  ])
)

describe('default workspace card', () => {
  // The auto-name error lives in the row's hover card, so its mark must sit inside that card's trigger,
  // and a row has one hover card, never two sharing one open state.
  it('puts a failed auto-name inside the one row hover card for every style', () => {
    for (const style of ['classic', 'compact', 'new']) {
      for (const linkCount of [0, 2]) {
        for (const hasRenameError of [false, true]) {
          const facts = {
            ws: { title: 'taniwha', name: 'taniwha', branch: 'b', identity: 'b', hasRenameError },
            options: { style, show: allShown, detailsRow: true },
            links: { count: linkCount },
            ports: { count: 0 },
            place: {},
            host: { kind: 'local' }
          }
          const drawn = flatten(compiled.render(facts, null).content)
          const where = `${style}, ${linkCount} links, error ${hasRenameError}`
          expect(
            drawn.filter(({ node }) => opensHoverCard(node)).length,
            where
          ).toBeLessThanOrEqual(1)
          const mark = drawn.find(({ node }) => node.el === 'RenameError')
          expect(Boolean(mark), where).toBe(hasRenameError)
          if (mark) {
            expect(
              mark.ancestors.some((node) => node.el === 'DetailsHover'),
              where
            ).toBe(true)
          }
        }
      }
    }
  })

  // Folder and git rows mix in Status grouping, so every style marks a folder row with its project too.
  it('shows the project chip on folder rows unless the group already names the project', () => {
    for (const style of ['classic', 'compact', 'new']) {
      for (const hideRepoBadge of [false, true]) {
        const facts = {
          ws: { kind: 'folder', title: 'notes', name: 'notes', branch: '', identity: null },
          repo: { id: 'r', name: 'notes', ssh: false },
          options: { style, show: allShown, detailsRow: true },
          links: { count: 0 },
          ports: { count: 0 },
          place: { hideRepoBadge },
          host: { kind: 'local' }
        }
        const drawn = flatten(compiled.render(facts, null).content)
        expect(
          drawn.some(({ node }) => node.el === 'RepoChip'),
          `${style}, hideRepoBadge ${hideRepoBadge}`
        ).toBe(!hideRepoBadge)
      }
    }
  })

  // Folding line 2 into the title row must not drop any of what it drew, nor change two-line Minimal.
  it('keeps every Minimal card part when its cards are single-line', () => {
    const draw = (singleLine: boolean | undefined, title = 'Fix math') => {
      const { content, frame } = compiled.render(
        {
          ws: { title, name: title, branch: 'fix/math', identity: 'fix/math' },
          options: {
            style: 'v2',
            show: { ...allShown, host: true, inlineAgents: true },
            detailsRow: true,
            agentRows: 'compact',
            ...(singleLine === undefined ? {} : { singleLine })
          },
          git: { conflictOperation: 'cherry-pick', cacheTimerActive: true },
          agents: { count: 2 },
          lineage: { toggleable: true },
          links: { count: 1, nonReviewCount: 0, hasReview: true },
          ports: { count: 1 },
          place: {},
          host: { kind: 'ssh', contextLabel: 'lab' }
        },
        null
      )
      const parts = flatten(content)
      const inMetaRow = ({ ancestors }: (typeof parts)[number]) =>
        ancestors.some((node) => node.props.marker === 'meta-row')
      const names = (drawn: typeof parts) =>
        drawn
          .map(({ node }) => node.el)
          .filter((el) => !['Row', 'Stack', 'DetailsHover'].includes(el))
          .sort()
      return {
        singleLine: frame.singleLine,
        titleRow: names(parts.filter((part) => !inMetaRow(part))),
        metaRow: names(parts.filter(inMetaRow))
      }
    }
    const line2 = [
      'AgentMarkStack',
      'CacheTimer',
      'ChildToggle',
      'ConflictBadge',
      'HostBadge',
      'IdentityLabel',
      'Indicators',
      'TitlePrSlot'
    ]
    const line1 = ['Agents', 'NotificationsMuted', 'SshControl', 'Title', 'TitleStatus']
    const twoLine = { singleLine: false, titleRow: line1, metaRow: line2 }
    expect(draw(undefined)).toEqual(twoLine)
    expect(draw(false)).toEqual(twoLine)
    expect(draw(true)).toEqual({
      singleLine: true,
      titleRow: [...line1, ...line2].sort(),
      metaRow: []
    })
    // A branch that repeats the title is dropped from the single line only.
    expect(draw(true, ' Fix/Math ').titleRow).not.toContain('IdentityLabel')
    expect(draw(false, ' Fix/Math ')).toEqual(twoLine)
  })
})
