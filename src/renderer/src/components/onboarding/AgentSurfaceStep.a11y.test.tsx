// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AgentSurfaceStep } from './AgentSurfaceStep'

afterEach(cleanup)

it('names the agent surface radio group for screen readers', () => {
  render(<AgentSurfaceStep agentSurface="chat" onSelect={() => {}} />)
  expect(screen.getByRole('radiogroup', { name: 'Chat or Terminal' })).toBeTruthy()
})
