// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { confirmDiscardUnsavedDraft } from '../type-ahead/manage-settings-navigation'
import RunTargetCombobox from './RunTargetCombobox'

afterEach(() => {
  cleanup()
})

describe('RunTargetCombobox manage-hosts keyboard guard', () => {
  it('does not auto-arm or trigger manage-hosts on non-matching filter Enter or ArrowRight, but allows explicit ArrowDown + Enter', () => {
    const onManageHosts = vi.fn()
    render(
      <TooltipProvider>
        <RunTargetCombobox
          hostOptions={[
            {
              id: 'local',
              hostId: LOCAL_EXECUTION_HOST_ID,
              label: 'This computer',
              detail: 'Local',
              available: true,
              onSelect: vi.fn()
            }
          ]}
          selectedHostId="local"
          fieldName="Computer"
          onManageHosts={onManageHosts}
        />
      </TooltipProvider>
    )

    const input = screen.getByRole('combobox', { name: 'Computer' })
    fireEvent.change(input, { target: { value: 'does-not-exist' } })

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onManageHosts).not.toHaveBeenCalled()

    // Explicit navigation reaches Manage hosts, and ArrowRight still does not activate it.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(onManageHosts).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onManageHosts).toHaveBeenCalledTimes(1)
  })
})

describe('confirmDiscardUnsavedDraft', () => {
  it('gates navigation on confirmation only when a draft has unsaved changes', async () => {
    const confirm = vi.fn(async () => false)
    await expect(confirmDiscardUnsavedDraft(confirm, false, 'projects')).resolves.toBe(true)
    expect(confirm).not.toHaveBeenCalled()

    await expect(confirmDiscardUnsavedDraft(confirm, true, 'projects')).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)

    confirm.mockResolvedValueOnce(true)
    await expect(confirmDiscardUnsavedDraft(confirm, true, 'hosts')).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})
