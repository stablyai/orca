// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

const mocks = vi.hoisted(() => ({
  support: true,
  openGitGraph: vi.fn(),
  probes: 0,
  supportHosts: [] as (string | undefined)[],
  probeHosts: [] as (string | undefined)[]
}))

vi.mock('@/i18n/i18n', () => ({
  getIntlLocale: () => 'en-US',
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('../panel/worktree-scope', () => ({
  useSourceControlState: <T,>(selector: (state: unknown) => T) => selector({})
}))
vi.mock('@/lib/source-control/graph/git-graph-tab', () => ({
  gitGraphScope: () => undefined,
  gitGraphSupport: (_worktreeId: string, executionHostId?: string) => {
    mocks.supportHosts.push(executionHostId)
    return mocks.support
  },
  probeGitGraphSupport: async (_worktreeId: string, executionHostId?: string) => {
    mocks.probes += 1
    mocks.probeHosts.push(executionHostId)
    return mocks.support
  },
  gitGraphUpdateMessage: () => 'Update Orca on build-box to open the Git Graph',
  openGitGraph: mocks.openGitGraph
}))

import { GitGraphOpenButton, useGitGraphSupport } from './git-graph-open-button'

function PanelGraphButton({
  buttonShown = true,
  executionHostId
}: {
  buttonShown?: boolean
  executionHostId?: ExecutionHostId
}) {
  const support = useGitGraphSupport('wt-1', true, executionHostId)
  return buttonShown ? <GitGraphOpenButton worktreeId="wt-1" support={support} /> : null
}

afterEach(() => {
  mocks.probes = 0
  mocks.supportHosts.length = 0
  mocks.probeHosts.length = 0
  cleanup()
  vi.clearAllMocks()
})

function renderButton(): HTMLButtonElement {
  render(
    <TooltipProvider>
      <PanelGraphButton />
    </TooltipProvider>
  )
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Graph' })
}

describe('GitGraphOpenButton', () => {
  it('opens Git Graph from a labeled button when the host supports it', async () => {
    mocks.support = true
    const button = renderButton()
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(button)
    expect(mocks.openGitGraph).toHaveBeenCalledWith('wt-1')
  })

  it('does not open Git Graph on a host without support', () => {
    mocks.support = false
    const button = renderButton()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(mocks.openGitGraph).not.toHaveBeenCalled()
  })

  it('probes once for a supported host', async () => {
    mocks.support = true
    const button = renderButton()
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull())
    expect(mocks.probes).toBe(1)
  })

  it('probes the explicit panel host rather than the active workspace copy', async () => {
    mocks.support = true
    render(
      <TooltipProvider>
        <PanelGraphButton executionHostId="runtime:build-box" />
      </TooltipProvider>
    )

    await waitFor(() => expect(mocks.probeHosts).toContain('runtime:build-box'))
    expect(mocks.supportHosts).toContain('runtime:build-box')
  })

  it('rechecks support when the button returns while the host was unsupported', async () => {
    mocks.support = false
    const view = render(
      <TooltipProvider>
        <PanelGraphButton />
      </TooltipProvider>
    )
    await waitFor(() => expect(mocks.probes).toBe(1))
    expect(screen.getByRole('button', { name: 'Graph' }).getAttribute('aria-disabled')).toBe('true')

    // The filter row hides the button; meanwhile the host is updated with no owner or status change.
    view.rerender(
      <TooltipProvider>
        <PanelGraphButton buttonShown={false} />
      </TooltipProvider>
    )
    mocks.support = true
    view.rerender(
      <TooltipProvider>
        <PanelGraphButton />
      </TooltipProvider>
    )
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Graph' })
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull())
  })
})
