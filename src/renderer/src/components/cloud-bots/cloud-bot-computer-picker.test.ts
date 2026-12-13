import { describe, expect, it } from 'vitest'
import { buildRunTargetRows } from '@/components/new-workspace/run-target/run-target-options'
import type { RunTargetHostOption } from '@/components/new-workspace/run-target/run-target-options'
import { cloudBotComputerPickerProps } from './cloud-bot-computer-picker'

const host = (id: string): RunTargetHostOption => ({
  id,
  hostId: id === 'local' ? 'local' : `runtime:${id}`,
  label: id,
  detail: '',
  available: true
})

describe('New bot Computer list with Orca Cloud', () => {
  it('adds Orca Cloud as its own row and never as a host', () => {
    let selected = false
    const props = cloudBotComputerPickerProps({
      offered: true,
      selected,
      setSelected: (next) => {
        selected = next
      }
    })
    const hosts = [host('local'), host('g16')]
    const { rows } = buildRunTargetRows({
      hostOptions: hosts,
      recipes: props.recipes ?? [],
      query: '',
      hasAddHost: false
    })
    expect(rows.map((row) => row.kind)).toEqual(['host', 'orca-cloud', 'host'])
    expect(rows.filter((row) => row.kind === 'host').map((row) => row.option.id)).toEqual([
      'local',
      'g16'
    ])
    props.onRecipeChange?.('cloud-bot')
    expect(selected).toBe(true)
    props.onRecipeChange?.(null)
    expect(selected).toBe(false)
  })

  it('offers Run on\'s sign-in row when signed out, which signs in rather than picks', () => {
    let signIns = 0
    const props = cloudBotComputerPickerProps({
      offered: false,
      selected: false,
      setSelected: () => {},
      signIn: () => {
        signIns += 1
      }
    })
    expect(props.orcaCloudAvailability).toBe('needs-sign-in')
    expect(props.recipes).toBeUndefined()
    const { rows } = buildRunTargetRows({
      hostOptions: [host('local')],
      recipes: [],
      query: '',
      hasAddHost: false,
      orcaCloudOffered: true
    })
    expect(rows.map((row) => row.kind)).toEqual(['host', 'orca-cloud'])
    props.onSelectOrcaCloud?.()
    expect(signIns).toBe(1)
  })

  it('offers nothing to an account without cloud.bots', () => {
    expect(
      cloudBotComputerPickerProps({ offered: false, selected: false, setSelected: () => {} })
    ).toEqual({})
  })
})
