// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type * as httpLinkOpen from '@/lib/browser/navigation/app-http-link-open'
import type { AgentCliUpdate } from '../../../../shared/agent-launch/installation/agent-cli-update'
import { AgentCliUpdateButton } from './AgentCliUpdateButton'

const { copyAgentCliUpdateCommand, openAppHttpLink } = vi.hoisted(() => ({
  copyAgentCliUpdateCommand: vi.fn(),
  openAppHttpLink: vi.fn()
}))
vi.mock('@/components/status-bar/updates/AgentCliUpdateList', () => ({ copyAgentCliUpdateCommand }))
vi.mock('@/lib/browser/navigation/app-http-link-open', async (importOriginal) => ({
  ...(await importOriginal<typeof httpLinkOpen>()),
  openAppHttpLink
}))

const DEVIN: AgentCliUpdate = {
  agent: 'devin',
  installedVersion: '1.2.0',
  latestVersion: '1.3.0',
  command: 'brew upgrade devin',
  runnable: false
}
const initial = useAppStore.getState()

function agentCliUpdates(update: AgentCliUpdate | null) {
  return new Map([['', { updates: update ? [update] : [], runs: {} }]])
}
function show(update: AgentCliUpdate | null) {
  useAppStore.setState({ checkAgentCliUpdates: vi.fn(), agentCliUpdates: agentCliUpdates(update) })
  return render(
    <TooltipProvider>
      <AgentCliUpdateButton detectionTarget={{ kind: 'local' }} agent="devin" />
    </TooltipProvider>
  )
}

beforeEach(() => {
  copyAgentCliUpdateCommand.mockReset().mockResolvedValue(true)
  openAppHttpLink.mockReset()
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

it('renders nothing while current, and Update for an update Orca runs itself', () => {
  const current = show(null)
  expect(current.container.innerHTML).toBe('')
  current.unmount()
  show({ ...DEVIN, command: 'devin update', runnable: true })
  expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy()
  expect(screen.queryByText('Update available')).toBeNull()
})

it('copies a manual command and says so', async () => {
  show(DEVIN)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Update available' })))
  expect(copyAgentCliUpdateCommand).toHaveBeenCalledWith(
    'brew upgrade devin',
    expect.any(Function),
    {
      announce: false
    }
  )
  expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  act(() =>
    useAppStore.setState({
      agentCliUpdates: agentCliUpdates({ ...DEVIN, command: 'devin update' })
    })
  )
  expect(screen.getByRole('button', { name: 'Update available' })).toBeTruthy()
})

it('opens a manual update page instead of copying', () => {
  show({ ...DEVIN, command: 'https://devin.acme/update' })
  fireEvent.click(screen.getByRole('button', { name: 'Update available' }))
  expect(openAppHttpLink).toHaveBeenCalledWith(
    'https://devin.acme/update',
    expect.objectContaining({ event: expect.anything() })
  )
  expect(copyAgentCliUpdateCommand).not.toHaveBeenCalled()
})

it('shows a message-only update as a chip, not a control', () => {
  show({ ...DEVIN, command: '', message: 'Update Devin with the tool that installed it.' })
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText('Update available')).toBeTruthy()
})
