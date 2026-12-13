// @vitest-environment happy-dom
// The Run on menu's Orca Cloud row says when the workspace sleeps and how many sandbox hours are left,
// on hover and for screen readers, without adding a visible line.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setCloudSleepMinutesForTest } from '@/lib/orca-cloud/cloud-sleep-config'
import { RunTargetOrcaCloudRow } from './RunTargetOrcaCloudRow'
import type { OrcaCloudRunTargetAccess } from './orca-cloud-run-target-access'

afterEach(() => {
  cleanup()
  setCloudSleepMinutesForTest(null)
})

function row(access: OrcaCloudRunTargetAccess): HTMLElement {
  render(
    <TooltipProvider>
      <div role="listbox">
        <RunTargetOrcaCloudRow
          recipe={null}
          access={access}
          pending={false}
          armed={false}
          current={false}
          optionId="cloud"
          onArm={vi.fn()}
          onSelect={vi.fn()}
          onBlockedAction={vi.fn()}
        />
      </div>
    </TooltipProvider>
  )
  return screen.getByRole('option')
}

describe('Run on → Orca Cloud row: sleep and hours', () => {
  it('says both windows the control plane enforces and the hours left', () => {
    setCloudSleepMinutesForTest({ idle: 15, detached: 2 })
    const option = row({ state: 'entitled', remainingSeconds: 41.5 * 3600 })
    expect(option.getAttribute('aria-description')).toBe(
      'Sleeps after 15 min idle, or 2 min once Orca is closed · 41.5 sandbox hours left'
    )
    // No new visible line: the row still reads "Orca Cloud" and its specs.
    expect(option.textContent).not.toMatch(/Sleeps|hours? left/)
  })

  it('says only the general window where the control plane has no shorter one', () => {
    setCloudSleepMinutesForTest({ idle: 15, detached: null })
    expect(
      row({ state: 'entitled', remainingSeconds: 3600 }).getAttribute('aria-description')
    ).toBe('Sleeps after 15 min idle · 1 sandbox hour left')
  })

  it('says nothing it does not know, and a fix to run first still wins', () => {
    expect(row({ state: 'loading' }).getAttribute('aria-description')).toBeNull()
    cleanup()
    setCloudSleepMinutesForTest({ idle: 15, detached: 2 })
    expect(row({ state: 'unknown' }).getAttribute('aria-description')).toBe(
      'Sleeps after 15 min idle, or 2 min once Orca is closed'
    )
    cleanup()
    expect(row({ state: 'signed-out' }).getAttribute('aria-description')).toBe(
      'Orca Cloud, signed out. Press Enter to sign in.'
    )
  })
})
