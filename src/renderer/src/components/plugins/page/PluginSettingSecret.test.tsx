// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginSettingSecret } from './PluginSettingSecret'

afterEach(() => {
  cleanup()
})

describe('PluginSettingSecret', () => {
  it('keeps the typed password until the save succeeds', async () => {
    let finishSave: (saved: boolean) => void = () => undefined
    const onCommit = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSave = resolve
          })
      )
      .mockResolvedValueOnce(true)
    render(
      <PluginSettingSecret id="token" configured={false} disabled={false} onCommit={onCommit} />
    )
    const input = document.getElementById('token') as HTMLInputElement
    const form = input.closest('form')!
    fireEvent.change(input, { target: { value: 'secret-value' } })
    fireEvent.submit(form)
    await act(async () => {
      await Promise.resolve()
    })
    expect(onCommit).toHaveBeenCalledWith('secret-value')
    expect(input.value).toBe('secret-value')

    await act(async () => {
      finishSave(false)
      await Promise.resolve()
    })
    expect(input.value).toBe('secret-value')
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()

    fireEvent.submit(form)
    await act(async () => {
      await Promise.resolve()
    })
    expect(input.value).toBe('')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
