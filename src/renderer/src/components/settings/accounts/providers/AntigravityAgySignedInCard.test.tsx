// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAgySignedInCard } from './AntigravityAgySignedInCard'

afterEach(() => {
  cleanup()
})

describe('AntigravityAgySignedInCard', () => {
  it('renders Signed in without agy jargon and triggers onShow from Show account', () => {
    const onShow = vi.fn()
    render(<AntigravityAgySignedInCard error={null} onShow={onShow} />)

    expect(screen.getByText('Signed in')).toBeTruthy()
    expect(screen.queryByText('agy is signed in')).toBeNull()
    expect(
      screen.getByText(
        'Show the account to see which one. macOS may ask you to allow keychain access.'
      )
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show account' }))
    expect(onShow).toHaveBeenCalledTimes(1)
  })

  it('shows the provided error instead of the default detail and disables Show account when busy', () => {
    render(
      <AntigravityAgySignedInCard
        error={<span role="alert">Keychain access denied.</span>}
        busy
        onShow={() => {}}
      />
    )

    expect(screen.getByText('Signed in')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Keychain access denied.')
    expect(
      screen.queryByText(
        'Show the account to see which one. macOS may ask you to allow keychain access.'
      )
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Show account' }).hasAttribute('disabled')).toBe(true)
  })
})
