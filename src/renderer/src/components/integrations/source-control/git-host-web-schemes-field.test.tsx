// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    save.mockImplementationOnce(async ({ gitHostWebSchemes }) => {
      const s = useAppStore.getState().settings!
      useAppStore.setState({ settings: { ...s, gitHostWebSchemes } })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('waits for the renderer store publication without showing a save error', async () => {
    seed({})
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(box).toHaveProperty('value', 'a.test=http')
  })

  it('clears a successful save error when a later publication reflects the saved value', async () => {
    seed({})
    let resolveSave!: () => void
    save.mockImplementationOnce(() => new Promise<void>((resolve) => (resolveSave = resolve)))
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    await act(async () => resolveSave())
    expect(screen.queryByRole('alert')).toBeNull()
    externalSave({ 'a.test': 'http' })
    await waitFor(() => expect(box).toHaveProperty('value', 'a.test=http'))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.blur(box)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps newer edits when a delayed publication confirms an earlier save', async () => {
    seed({})
    let resolveSave!: () => void
    save.mockImplementationOnce(() => new Promise<void>((resolve) => (resolveSave = resolve)))
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    await act(async () => resolveSave())
    fireEvent.change(box, { target: { value: 'b.test=http' } })
    externalSave({ 'a.test': 'http' })
    expect(box).toHaveProperty('value', 'b.test=http')
    fireEvent.blur(box)
    expect(save).toHaveBeenLastCalledWith({ gitHostWebSchemes: { 'b.test': 'http' } })
  })

  it('retries an empty intended map even when the renderer still has the empty map', async () => {
    seed({})
    let resolveEnablement!: () => void
    save
      .mockImplementationOnce(() => new Promise<void>((resolve) => (resolveEnablement = resolve)))
      .mockRejectedValueOnce(new Error('boom'))
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.blur(box)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(3))
    expect(save).toHaveBeenLastCalledWith({ gitHostWebSchemes: {} })
    await act(async () => resolveEnablement())
  })
  function deferredSave(): { resolve: (schemes: Record<string, 'http' | 'https'>) => void } {
    let resolve!: (schemes: Record<string, 'http' | 'https'>) => void
    save.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          const callNumber = save.mock.calls.length
          resolve = (schemes) => {
            // Production never publishes an older save once a newer one was submitted.
            if (save.mock.calls.length === callNumber) {
              const s = useAppStore.getState().settings!
              useAppStore.setState({ settings: { ...s, gitHostWebSchemes: schemes } })
            }
            done()
          }
        })
    )
    return { resolve: (schemes) => resolve(schemes) }
  }

  function externalSave(schemes: Record<string, 'http' | 'https'>): void {
    const s = useAppStore.getState().settings!
    act(() => useAppStore.setState({ settings: { ...s, gitHostWebSchemes: schemes } }))
  }

  it('adopts an external save after the draft returns to the submitted text mid-save', async () => {
    seed({})
    const pending = deferredSave()
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    fireEvent.change(box, { target: { value: 'b.test=http' } })
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    await act(async () => pending.resolve({ 'a.test': 'http' }))
    externalSave({ 'c.test': 'http' })
    await waitFor(() => expect(box).toHaveProperty('value', 'c.test=http'))
    fireEvent.blur(box)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps a draft that differs from the completed save and still saves it', async () => {
    seed({})
    const pending = deferredSave()
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    fireEvent.change(box, { target: { value: 'b.test=http' } })
    await act(async () => pending.resolve({ 'a.test': 'http' }))
    externalSave({ 'c.test': 'http' })
    expect(box).toHaveProperty('value', 'b.test=http')
    fireEvent.blur(box)
    expect(save).toHaveBeenLastCalledWith({ gitHostWebSchemes: { 'b.test': 'http' } })
  })

  it('writes a clearing edit made while an earlier save is still pending', async () => {
    seed({})
    const pending = deferredSave()
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.blur(box)
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith({ gitHostWebSchemes: {} })
    await act(async () => pending.resolve({ 'a.test': 'http' }))
    expect(box).toHaveProperty('value', '')
  })

  it('keeps an unfinished line typed while a save is pending', async () => {
    seed({})
    const pending = deferredSave()
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    fireEvent.change(box, { target: { value: 'a.test=http\nb.test=' } })
    await act(async () => pending.resolve({ 'a.test': 'http' }))
    expect(box).toHaveProperty('value', 'a.test=http\nb.test=')
  })

  it('clears the failure alert when the user edits', async () => {
    seed({})
    save.mockRejectedValueOnce(new Error('boom'))
    render(<GitHostWebSchemesField />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'a.test=http' } })
    fireEvent.blur(box)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'a.test=https' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
