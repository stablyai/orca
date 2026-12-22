// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MachineHealthCard } from './MachineHealthCard'
import type { QuiboComputerOption } from './quibo-shell-types'

afterEach(cleanup)

const computer: QuiboComputerOption = {
  id: 'mini',
  label: 'Mac mini',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: '100.110.82.11'
}

const health = {
  hostname: 'Mac mini',
  address: '100.110.82.11',
  cpuPercent: 88,
  memoryUsedGb: 10.1,
  memoryTotalGb: 16,
  memoryFreeGb: 5.9,
  memoryFreePercent: 37,
  workerSlotsActive: 0,
  workerSlotsMax: 5,
  engineOnline: true,
  notionConnected: true
}

describe('MachineHealthCard workers', () => {
  it('shows the live agent override instead of engine-only zero', () => {
    render(<MachineHealthCard computer={computer} health={health} workerSlotsActive={4} />)
    expect(screen.getByTestId('machine-health-workers').textContent).toMatch(
      /Workers:\s*4\s*\/\s*5/
    )
  })

  it('falls back to engine workerSlotsActive when no override is passed', () => {
    render(<MachineHealthCard computer={computer} health={health} />)
    expect(screen.getByTestId('machine-health-workers').textContent).toMatch(
      /Workers:\s*0\s*\/\s*5/
    )
  })
})
