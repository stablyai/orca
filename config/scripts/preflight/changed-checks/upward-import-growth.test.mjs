import { expect, it } from 'vitest'
import { scanUpwardImportGrowth } from './upward-import-growth.mjs'

const panel = "import { Panel } from '@/components/panel'\n"
const dialog = "import { Dialog } from '../components/dialog'\n"
const whole = { file: 'src/renderer/src/lib/a.ts', basePath: 'src/renderer/src/lib/a.ts' }
const part = { file: 'src/renderer/src/lib/a-part.ts', basePath: null, baseSource: null }

it('lets a split repeat the imports its files already had, but not add one', () => {
  const kept = { ...whole, baseSource: panel, source: panel }
  expect(scanUpwardImportGrowth([kept, { ...part, source: panel }])).toEqual([])
  expect(scanUpwardImportGrowth([kept, { ...part, source: panel + dialog }])).toMatchObject([
    { filename: 'src/renderer/src/lib/a-part.ts', labels: [{ span: { line: 2 } }] }
  ])
})
