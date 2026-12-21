// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { pipeline } from './QuiboFactory.fixture'

afterEach(cleanup)

it('opens Ticket Detail when a Pipeline ticket link is clicked, and Back returns to the Pipeline', async () => {
  render(<TooltipProvider>{pipeline.render()}</TooltipProvider>)
  const pipelineTab = await screen.findByRole('tab', { name: 'Pipeline' })
  fireEvent.mouseDown(pipelineTab, { button: 0 })
  await screen.findByText('DEMO-115')

  fireEvent.click(screen.getByText('DEMO-115'))

  await screen.findByRole('tab', { name: 'Overview' })
  expect(screen.getByRole('tab', { name: 'Timeline' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Trace' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Back' }))

  await waitFor(() => expect(screen.queryByRole('tab', { name: 'Overview' })).toBeNull())
  expect(screen.getByText('DEMO-115')).toBeTruthy()
})
