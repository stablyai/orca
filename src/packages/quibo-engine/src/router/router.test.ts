import { describe, expect, it } from 'vitest'
import { routeTicket, type WorkflowRegistry } from './index'

const registry = (...names: string[]): WorkflowRegistry => ({ has: (n) => names.includes(n) })

describe('routeTicket', () => {
  it('routes bugfix and feature to defaults and prefers personal over org rules', () => {
    const reg = registry('bugfix', 'feature', 'org-big', 'my-four-reviewers')
    const config = {
      rules: [
        {
          layer: 'org' as const,
          types: ['feature' as const],
          sizes: ['large' as const],
          workflow: 'org-big'
        },
        { layer: 'personal' as const, types: ['feature' as const], workflow: 'my-four-reviewers' }
      ]
    }
    expect(routeTicket({ type: 'bugfix' }, config, reg)).toMatchObject({
      workflow: 'bugfix',
      source: 'default'
    })
    expect(routeTicket({ type: 'feature', size: 'large' }, config, reg)).toMatchObject({
      workflow: 'my-four-reviewers',
      layer: 'personal'
    })
    expect(
      routeTicket({ type: 'feature', size: 'large' }, { rules: [config.rules[0]] }, reg)
    ).toMatchObject({
      workflow: 'org-big'
    })
  })

  it('skips rules naming workflows the registry lacks and reports unroutable', () => {
    const config = {
      rules: [{ layer: 'org' as const, sizes: ['small' as const], workflow: 'gone' }]
    }
    expect(
      routeTicket({ type: 'bugfix', size: 'small' }, config, registry('bugfix'))
    ).toMatchObject({
      kind: 'routed',
      workflow: 'bugfix'
    })
    expect(routeTicket({ type: 'feature', size: 'small' }, config, registry())).toMatchObject({
      kind: 'unroutable'
    })
  })
})
