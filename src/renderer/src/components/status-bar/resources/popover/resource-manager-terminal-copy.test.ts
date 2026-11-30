import { describe, expect, it } from 'vitest'
import {
  getResourceManagerAriaLabel,
  getResourceManagerTooltipLines
} from './resource-manager-terminal-copy'

const base = { sessionCount: 12, spaceScanReady: false }

function orcaLine(args: { orcaMemoryLabel: string | null; orcaMemoryShown: boolean }) {
  return getResourceManagerTooltipLines({ ...base, ...args }).find(
    (line) => line.id === 'orca-memory'
  )?.text
}

describe('status bar Orca memory copy', () => {
  it('names the figure "Orca", like the Resources panel row', () => {
    expect(orcaLine({ orcaMemoryLabel: '1.1 GB', orcaMemoryShown: true })).toBe('Orca: 1.1 GB')
    expect(getResourceManagerAriaLabel({ ...base, orcaMemoryLabel: '1.1 GB' })).toBe(
      'Resource Manager, Orca memory 1.1 GB, 12 terminal sessions'
    )
  })

  it('says how to get a reading when the figure is on but unavailable or aged out', () => {
    expect(orcaLine({ orcaMemoryLabel: null, orcaMemoryShown: true })).toBe(
      'Open Resources to read Orca memory'
    )
  })

  it('adds no line when the setting is off or on the web client', () => {
    expect(orcaLine({ orcaMemoryLabel: null, orcaMemoryShown: false })).toBeUndefined()
  })
})
