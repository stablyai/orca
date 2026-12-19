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

  it('renders ProjectNameBadge on line 2 only for Minimal/PR focused when eligible and enabled', () => {
    const base = {
      ws: {
        kind: 'git',
        title: 'fix-login',
        name: 'fix-login',
        branch: 'fix/login',
        identity: null
      },
      repo: { id: 'r1', name: 'billing-service', ssh: false },
      links: { count: 0 },
      ports: { count: 0 },
      agents: { count: 0 },
      host: { kind: 'local' }
    }
    const render = (style: string, projectName: boolean, showProjectNameBadge: boolean) =>
      compiled.render(
        {
          ...base,
          options: { style, show: allShown, detailsRow: true, projectName },
          place: { showProjectNameBadge, hideRepoBadge: !showProjectNameBadge }
        },
        null
      )
    for (const style of ['v2', 'new']) {
      const shown = render(style, true, true)
      const badge = flatten(shown.content).find(({ node }) => node.el === 'ProjectNameBadge')
      expect(badge, style).toBeDefined()
      expect(shown.frame.singleLine, style).toBe(false)
      expect(
        flatten(render(style, false, true).content).some(
          ({ node }) => node.el === 'ProjectNameBadge'
        )
      ).toBe(false)
      expect(
        flatten(render(style, true, false).content).some(
          ({ node }) => node.el === 'ProjectNameBadge'
        )
      ).toBe(false)
    }
    for (const style of ['classic', 'compact']) {
      expect(
        flatten(render(style, true, true).content).some(
          ({ node }) => node.el === 'ProjectNameBadge'
        )
      ).toBe(false)
    }
  })

  it('marks crowded line 2 host badges to drop at tight width while keeping server mark', () => {
    const drawn = flatten(
      compiled.render(
        {
          ws: {
            kind: 'git',
            title: 'fix-login',
            name: 'fix-login',
            branch: 'ama/fix-login',
            identity: 'ama/fix-login'
          },
          repo: { id: 'r1', name: 'billing-service', ssh: true },
          links: { count: 1, nonReviewCount: 1, issue: true, hasReview: true },
          ports: { count: 1 },
          agents: { count: 3 },
          host: { kind: 'ssh', contextLabel: 'devbox' },
          options: {
            style: 'v2',
            show: { ...allShown, inlineAgents: true, host: true },
            detailsRow: true,
            projectName: true,
            agentRows: 'compact'
          },
          place: { showProjectNameBadge: true }
        },
        null
      ).content
    )
    expect(drawn.some(({ node }) => node.el === 'ProjectNameBadge')).toBe(true)
    expect(drawn.find(({ node }) => node.el === 'HostBadge')?.node.props.dropAtNarrow).toBe(true)
    expect(drawn.some(({ node }) => node.el === 'SshControl')).toBe(true)

    const runtimeDrawn = flatten(
      compiled.render(
        {
          ws: {
            kind: 'git',
            title: 'fix-login',
            name: 'fix-login',
            branch: 'ama/fix-login',
            identity: 'ama/fix-login'
          },
          repo: { id: 'r1', name: 'billing-service', ssh: false },
          links: { count: 0 },
          ports: { count: 0 },
          agents: { count: 1 },
          host: { kind: 'runtime', contextLabel: 'linux-box' },
          options: {
            style: 'v2',
            show: { ...allShown, inlineAgents: true, host: true },
            detailsRow: true,
            projectName: true,
            agentRows: 'compact'
          },
          place: { showProjectNameBadge: true }
        },
        null
      ).content
    )
    expect(runtimeDrawn.find(({ node }) => node.el === 'HostBadge')?.node.props.dropAtNarrow).toBe(
      true
    )
    expect(
      runtimeDrawn.find(({ node }) => node.el === 'RuntimeHostMark')?.node.props.narrowOnly
    ).toBe(true)
  })

  it('hides only the card RepoChip when projectBadge is off in Minimal/PR focused', () => {
    const base = {
      ws: {
        kind: 'git',
        title: 'fix-login',
        name: 'fix-login',
        branch: 'fix/login',
        identity: null
      },
      repo: { id: 'r1', name: 'billing-service', ssh: true },
      links: { count: 0 },
      ports: { count: 0 },
      agents: { count: 0 },
      host: { kind: 'ssh' },
      place: { showProjectNameBadge: true }
    }
    for (const style of ['v2', 'new']) {
      const drawn = flatten(
        compiled.render(
          {
            ...base,
            options: {
              style,
              show: allShown,
              detailsRow: true,
              projectBadge: false,
              projectName: true
            }
          },
          null
        ).content
      )
      expect(
        drawn.some(({ node }) => node.el === 'RepoChip'),
        style
      ).toBe(false)
      expect(
        drawn.some(({ node }) => node.el === 'SshControl'),
        style
      ).toBe(true)
      expect(
        drawn.some(({ node }) => node.el === 'ProjectNameBadge'),
        style
      ).toBe(true)
    }
    for (const style of ['classic', 'compact']) {
      const drawn = flatten(
        compiled.render(
          {
            ...base,
            options: {
              style,
              show: allShown,
              detailsRow: true,
              projectBadge: false,
              projectName: true
            }
          },
          null
        ).content
      )
      expect(
        drawn.some(({ node }) => node.el === 'RepoChip'),
        style
      ).toBe(true)
    }
  })

  // The Option delete button keeps a long title clear only when the title ends its row, and a compact line
  // never draws ports, so ports alone must not leave an empty indicator row after the title.
  it('draws no indicator row after the title on a compact line with only ports', () => {
    const facts = {
      ws: { kind: 'folder', title: 'worker', name: 'worker', branch: '', identity: null },
      options: { style: 'compact', show: allShown, detailsRow: true },
      links: { count: 0 },
      ports: { count: 2 },
      place: { compactLine: true, deleteQuickAction: true },
      host: { kind: 'local' }
    }
    const row = flatten(compiled.render(facts, null).content).find(
      ({ node }) => node.props.marker === 'delete-covers-end'
    )
    const drawn = row?.node.children.filter(isDrawn).map((child) => child.props.el)
    expect(drawn).toContain('Title')
    expect(drawn).not.toContain('Row')
  })

  it('draws NewTabQuickAction with the trailing cover marker and yields to DeleteQuickAction', () => {
    for (const style of ['v2', 'new', 'classic', 'compact']) {
      const expectedMarker =
        style === 'v2' || style === 'new' ? 'delete-covers-status' : 'delete-covers-end'
      const withNewTab = flatten(
        compiled.render(
          {
            ws: {
              kind: 'git',
              title: 'feat-a',
              name: 'feat-a',
              branch: 'feat/a',
              identity: 'feat/a'
            },
            options: { style, show: allShown, detailsRow: true },
            links: { count: 0 },
            ports: { count: 0 },
            place: { deleteQuickAction: false, newTabQuickAction: true },
            host: { kind: 'local' }
          },
          null
        ).content
      )
      expect(
        withNewTab.some(({ node }) => node.el === 'NewTabQuickAction'),
        style
      ).toBe(true)
      expect(
        withNewTab.some(({ node }) => node.el === 'DeleteQuickAction'),
        style
      ).toBe(false)
      expect(
        withNewTab.some(({ node }) => node.props.marker === expectedMarker),
        style
      ).toBe(true)

      const withDelete = flatten(
        compiled.render(
          {
            ws: {
              kind: 'git',
              title: 'feat-a',
              name: 'feat-a',
              branch: 'feat/a',
              identity: 'feat/a'
            },
            options: { style, show: allShown, detailsRow: true },
            links: { count: 0 },
            ports: { count: 0 },
            place: { deleteQuickAction: true, newTabQuickAction: false },
            host: { kind: 'local' }
          },
          null
        ).content
      )
      expect(
        withDelete.some(({ node }) => node.el === 'NewTabQuickAction'),
        style
      ).toBe(false)
      expect(
        withDelete.some(({ node }) => node.el === 'DeleteQuickAction'),
        style
      ).toBe(true)
      expect(
        withDelete.some(({ node }) => node.props.marker === expectedMarker),
        style
      ).toBe(true)
    }
  })
})
