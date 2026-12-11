// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { GitHostWebSchemesField } from './git-host-web-schemes-field'

const save = vi.fn()

function seed(schemes: Record<string, 'http' | 'https'> | null): void {
  const base = useAppStore.getInitialState()
  useAppStore.setState({
    ...base,
    settings: schemes ? { ...getDefaultSettings(''), gitHostWebSchemes: schemes } : null,
    updateSettingsOrThrow: save
  })
}

describe('git host web schemes field', () => {
  beforeEach(() => {
    save.mockReset()
    save.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('does not save before settings load or for an unchanged draft', () => {
    seed(null)
    const { unmount } = render(<GitHostWebSchemesField />)
    expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(true)
    unmount()

    seed({ 'a.test': 'http' })
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.focus(box)
    fireEvent.blur(box)
    expect(save).not.toHaveBeenCalled()
  })

  it('shows a retryable error and keeps the draft when the save fails', async () => {
    seed({})
    save.mockRejectedValueOnce(new Error('boom'))
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(box).toHaveProperty('value', 'a.test=http')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})
