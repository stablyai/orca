// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentSurfaceTreatment } from './AgentSurfaceTreatment'
import { OnboardingStepper } from './OnboardingStepper'
import { useOnboardingFlowTelemetry } from './use-onboarding-flow-telemetry'
import { STEPS } from './use-onboarding-flow-types'

const track = vi.hoisted(() => vi.fn())
vi.mock('@/diagnostics/telemetry/telemetry', () => ({ track }))

afterEach(() => {
  cleanup()
  track.mockClear()
})

const progressSteps = STEPS.map((step, index) => ({ step, index }))

function Stepper({ bare }: { bare: boolean }): React.JSX.Element {
  return (
    <TooltipProvider>
      <OnboardingStepper
        progressSteps={progressSteps}
        stepIndex={0}
        progressStepIndex={0}
        bare={bare}
        onJump={() => {}}
      />
    </TooltipProvider>
  )
}

it('keeps the focused stepper bar when the page switches between treatment and control layouts', () => {
  const { rerender } = render(<Stepper bare />)
  const bar = screen.getAllByRole('button')[1]!
  act(() => bar.focus())
  expect(document.activeElement).toBe(bar)
  rerender(<Stepper bare={false} />)
  expect(bar.isConnected).toBe(true)
  expect(document.activeElement).toBe(bar)
  rerender(<Stepper bare />)
  expect(document.activeElement).toBe(bar)
})

it('offers Chat or Terminal as one radio group that arrow keys switch', async () => {
  const onSelect = vi.fn()
  render(
    <AgentSurfaceTreatment agentSurface="chat" onSelect={onSelect} noChatAgentDetected={false} />
  )
  expect(screen.getByRole('radiogroup')).toBeTruthy()
  const [chat, terminal] = screen.getAllByRole('radio')
  expect(chat!.getAttribute('aria-checked')).toBe('true')
  expect(terminal!.getAttribute('aria-checked')).toBe('false')
  act(() => chat!.focus())
  fireEvent.keyDown(chat!, { key: 'ArrowRight' })
  // Radix moves roving focus on the next task.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(document.activeElement).toBe(terminal)
  expect(onSelect).toHaveBeenCalledWith('terminal')
})

it('still picks the checked card when it is clicked, as a replay does to choose Chat again', () => {
  const onSelect = vi.fn()
  render(
    <AgentSurfaceTreatment agentSurface="chat" onSelect={onSelect} noChatAgentDetected={false} />
  )
  fireEvent.click(screen.getAllByRole('radio')[0]!)
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect).toHaveBeenCalledWith('chat')
  fireEvent.click(screen.getAllByRole('radio')[1]!)
  expect(onSelect).toHaveBeenCalledTimes(2)
  expect(onSelect).toHaveBeenLastCalledWith('terminal')
})

it('counts a step as viewed only once the settings it waits on have loaded', () => {
  const agentSurface = STEPS[0]
  const args = {
    settings: null,
    remappedLastCompletedStep: 0,
    currentStep: agentSurface,
    paintedThemeRef: { current: 'system' as const },
    preflightStatus: null,
    preflightStatusLoading: false,
    linearStatus: { connected: false, viewer: null },
    linearStatusChecked: false
  }
  const viewed = (): unknown[][] =>
    track.mock.calls.filter(([event]) => event === 'onboarding_step_viewed')
  const { rerender } = renderHook(
    (waitingForSettings: boolean) => useOnboardingFlowTelemetry({ ...args, waitingForSettings }),
    { initialProps: true }
  )
  expect(viewed()).toEqual([])
  rerender(false)
  expect(viewed()).toEqual([
    [
      'onboarding_step_viewed',
      { step: agentSurface.stepNumber, value_kind: agentSurface.valueKind }
    ]
  ])
})
