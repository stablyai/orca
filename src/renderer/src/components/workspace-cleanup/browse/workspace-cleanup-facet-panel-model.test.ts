import { describe, expect, it } from 'vitest'
import { fromMegabytes, toMegabytes } from './workspace-cleanup-facet-panel-model'

describe('toMegabytes', () => {
  it.each([0.5, 1.5, 1.001])('round-trips %s MB through stored bytes', (megabytes) => {
    expect(toMegabytes(fromMegabytes(megabytes))).toBe(megabytes)
  })
})
