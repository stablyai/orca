import { describe, expect, it } from 'vitest'

import { buildAgentCatalogEntries } from './agent-catalog-entries'

describe('Doubao Work catalog entry', () => {
  it('exposes the CLI binary, label and favicon domain to the agent picker', () => {
    const entry = buildAgentCatalogEntries().find((candidate) => candidate.id === 'doubao')

    expect(entry).toBeDefined()
    expect(entry?.cmd).toBe('doubao')
    expect(entry?.label).toBe('Doubao Work')
    expect(entry?.faviconDomain).toBe('www.doubao.com')
    expect(entry?.homepageUrl).toBe('https://www.doubao.com/work')
  })
})
