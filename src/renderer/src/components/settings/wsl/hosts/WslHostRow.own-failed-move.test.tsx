// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { useWslMoveOrchestratorStatus } from '../../../wsl-move/move-status/wsl-move-orchestrator-status'
import { ownMoveKeepsFailing } from './WslHostRow.fixture'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWslMoveOrchestratorStatus.setState({ records: {}, choicesLoaded: false })
})

const project = {
  id: 'api',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\api',
  displayName: 'api',
  badgeColor: '',
  addedAt: 1
}

it("shows Orca's own failed moves only while a project could still move", () => {
  useAppStore.setState({
    repos: [{ ...project, path: '/home/me/api', executionHostId: 'runtime:wsl%3Aubuntu' }]
  })
  render(<TooltipProvider>{ownMoveKeepsFailing.render()}</TooltipProvider>)
  expect(screen.queryByTestId('wsl-move-orchestrator-status')).toBeNull()
  cleanup()

  useAppStore.setState({ repos: [project] })
  render(<TooltipProvider>{ownMoveKeepsFailing.render()}</TooltipProvider>)
  expect(screen.getByTestId('wsl-move-orchestrator-status')).toBeTruthy()
})
