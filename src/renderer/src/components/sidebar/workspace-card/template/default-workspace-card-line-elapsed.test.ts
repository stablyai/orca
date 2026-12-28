import { expect, it } from 'vitest'
import type { CardTemplateNode } from '#shared/workspace-cards/card-template-schema'
import { compileCardTemplate, type CardElementRegistry } from './card-template-compiler'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from './default-workspace-card'

it('keeps a worker’s elapsed time on a line another window owns', () => {
  const evaluated: string[] = []
  const names = new Map<string, Set<string>>()
  const visit = (node: CardTemplateNode): void => {
    const props = names.get(node.el) ?? new Set<string>()
    Object.keys(node.props ?? {}).forEach((prop) => props.add(prop))
    names.set(node.el, props)
    node.children?.forEach(visit)
  }
  Object.values(DEFAULT_WORKSPACE_CARD_TEMPLATE.defs ?? {}).forEach(visit)
  visit(DEFAULT_WORKSPACE_CARD_TEMPLATE.root)
  const registry: CardElementRegistry<null> = Object.fromEntries(
    [...names].map(([el, props]) => [
      el,
      {
        kind: 'inline' as const,
        props: [...props],
        render: () => {
          evaluated.push(el)
          return null
        }
      }
    ])
  )
  compileCardTemplate(DEFAULT_WORKSPACE_CARD_TEMPLATE, registry).render(
    {
      ws: { title: 't', name: 't' },
      options: { style: 'compact', show: {} },
      links: { count: 0 },
      ports: { count: 0 },
      host: { kind: 'local' },
      place: { compactLine: true, lineStartedAt: 1, windowMarkerLabel: 'Window 2' }
    },
    null
  )
  expect(evaluated).toContain('LineElapsed')
})
