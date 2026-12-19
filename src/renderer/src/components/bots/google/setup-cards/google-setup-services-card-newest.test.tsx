// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../../../../../shared/google/google-setup-run'
import { GoogleSetupServicesCard } from './GoogleSetupChoiceCards'

const answered = vi.hoisted(() => vi.fn())
vi.mock('./google-setup-run-store', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  answerGoogleSetup: answered
}))

// The path is chosen and the services question is the owner's: the card that is due.
const run: GoogleSetupRun = {
  id: 'run-1',
  botId: 'ivy',
  state: 'running',
  mode: 'guide-here',
  steps: {},
  answers: {},
  startedAt: 1,
  updatedAt: 1,
  revision: 1
}

function renderCard(newest: boolean): HTMLFieldSetElement | null {
  const { container } = render(
    <GoogleSetupServicesCard bot={{ hostId: 'local', id: 'ivy' }} run={run} newest={newest} />
  )
  return container.querySelector('fieldset')
}

afterEach(cleanup)

describe('the services card after the Home is replaced', () => {
  it('lets only the newest copy answer', () => {
    const picker = renderCard(true)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    expect(screen.queryByText('Continued further down.')).toBeNull()
    expect(picker?.disabled).toBe(false)
  })

  it('turns an older copy into a pointer to the newer one', () => {
    const picker = renderCard(false)
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    expect(screen.getByText('Continued further down.')).toBeTruthy()
    expect(picker?.disabled).toBe(true)
    expect(answered).not.toHaveBeenCalled()
  })
})
