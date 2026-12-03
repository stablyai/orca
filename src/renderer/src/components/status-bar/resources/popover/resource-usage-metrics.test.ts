import { expect, it } from 'vitest'
import { formatCpu, formatMemoryCompact } from './resource-usage-metrics'
import { resourceProjectGroupLabel } from './resource-project-group-label'
import type { Translate } from '@/i18n/use-translate'

const MB = 1024 * 1024
const GB = 1024 * MB

it('rounds to whole MB first and keeps GB labels short', () => {
  const cases: [number, string][] = [
    [1, '0 MB'],
    [380 * MB, '380 MB'],
    [1023.4 * MB, '1023 MB'],
    [1023.6 * MB, '1.0 GB'],
    [12.34 * GB, '12.3 GB'],
    [99.94 * GB, '99.9 GB'],
    [99.96 * GB, '100 GB'],
    [512 * GB, '512 GB']
  ]
  for (const [bytes, label] of cases) {
    expect(formatMemoryCompact(bytes)).toBe(label)
  }
})

it('shows CPU as whole percents, with <1% for small non-zero samples', () => {
  const cases: [number, string][] = [
    [0, '0%'],
    [-0.2, '0%'],
    [Number.NaN, '—'],
    [Number.POSITIVE_INFINITY, '—'],
    [0.01, '<1%'],
    [0.49, '<1%'],
    [0.5, '1%'],
    [34.4, '34%'],
    [304.1, '304%']
  ]
  for (const [percent, label] of cases) {
    expect(formatCpu(percent)).toBe(label)
  }
})

it('gives only a bare home-path project the localized home-folder label', () => {
  const t: Translate = (key) => `<${key}>`
  expect(resourceProjectGroupLabel('~', t)).toBe('<resourceManager.homeFolder>')
  expect(resourceProjectGroupLabel(' ~ ', t)).toBe('<resourceManager.homeFolder>')
  expect(resourceProjectGroupLabel('~/work', t)).toBe('~/work')
  expect(resourceProjectGroupLabel('atlas-web', t)).toBe('atlas-web')
})
