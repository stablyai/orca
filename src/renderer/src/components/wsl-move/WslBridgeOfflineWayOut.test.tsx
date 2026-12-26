// @vitest-environment happy-dom
// Whatever the grouping and whatever was dismissed, an offline project shows the step that fixes it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { wslBridgeOfflineMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { EditorFileLoadErrorView } from '../editor/loading/EditorFileLoadErrorView'
import { WorktreeCardWslBridgeOfflineBadge } from '../sidebar/workspace-card/identity/WorktreeCardWslBridgeOfflineBadge'
import { TerminalErrorToast } from '../terminal-pane/errors/TerminalErrorToast'
import { createIpcPtyTransport } from '../terminal-pane/pty-transport/ipc/pty-transport'
import { useErrorBesideWslBridgeOfflineStrip } from './wsl-bridge-offline-strip-shown'
import { useWslBridgeDistroRegistry } from './wsl-bridge-distro-registry'
import { useWslMoveDialogStore } from './wsl-move-dialog-store'
import { useWslMoveOrchestratorStatus } from './wsl-move-orchestrator-status'
import { WslBridgeOfflineWorkspaceStrip } from './WslBridgeOfflineWorkspaceStrip'
import { WslMoveProjectMenuItem } from './WslMoveProjectMenuItem'

const moveWslBridgeDistro = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./wsl-bridge-move-distro', () => ({ moveWslBridgeDistro }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const DISTRO = 'My Distro'
const PATH = '\\\\wsl.localhost\\My Distro\\home\\me\\proj'
const WORKTREE = `repo-1::${PATH}`
const repo: Repo = { id: 'repo-1', path: PATH, displayName: 'proj', badgeColor: '#000', addedAt: 1 }
const writeClipboardText = vi.fn(async (_text: string) => {})
const distroRegistrations = vi.fn(async () => [{ name: DISTRO, version: 2 }])

beforeEach(() => {
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} },
    wslMove: { distroRegistrations },
    ui: { writeClipboardText }
  })
  useAppStore.setState({
    repos: [repo],
    wslHostsAcceptNewWork: true,
    wslBridgeOffline: true,
    settings: {
      ...getDefaultSettings('/home/test'),
      experimentalWslHosts: true,
      wslBridgeRemovalNoticesDismissed: [
        'distro:my distro:wsl1',
        'distro:my distro:declined',
        'distro:my distro:switch-off'
      ]
    }
  })
  useWslMoveOrchestratorStatus.setState({
    choicesLoaded: true,
    records: {
      'my distro': {
        distro: DISTRO,
        state: { kind: 'parked', reason: 'declined', cause: 'not-asked' },
        answer: { choice: 'not-asked' },
        attempts: 0,
        appVersion: '1',
        updatedAt: 1
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  distroRegistrations.mockImplementation(async () => [{ name: DISTRO, version: 2 }])
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWslBridgeDistroRegistry.setState({ registry: null, checked: false })
  useWslMoveDialogStore.setState({ dialog: { stage: 'closed' } })
  useWslMoveOrchestratorStatus.setState({ records: {}, choicesLoaded: false })
})

const show = (node: React.ReactNode) => render(<TooltipProvider>{node}</TooltipProvider>)
const strip = <WslBridgeOfflineWorkspaceStrip worktreeId={WORKTREE} />
const move = () => screen.queryByRole('button', { name: 'Move to My Distro host…' })

it('offers Move in the open workspace after the user dismissed every card, with no host yet', async () => {
  show(strip)
  fireEvent.click(await screen.findByRole('button', { name: 'Move to My Distro host…' }))
  expect(moveWslBridgeDistro).toHaveBeenCalledWith(DISTRO, { kind: 'repo', id: 'repo-1' })
  await act(async () => {})
})

it('waits for the registry before naming a step, then gives WSL 1 its conversion command', async () => {
  let answer: (list: { name: string; version: number }[]) => void = () => {}
  distroRegistrations.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  show(strip)
  expect(screen.getByText(/no longer opens WSL projects from Windows/)).toBeTruthy()
  expect(move()).toBeNull()
  await act(async () => answer([{ name: DISTRO, version: 1 }]))
  expect(move()).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy wsl --set-version "My Distro" 2' }))
  })
  expect(writeClipboardText).toHaveBeenCalledWith('wsl --set-version "My Distro" 2')
})

it('offers no second Move while one runs, nor one that an unfinished host removal refuses', async () => {
  show(strip)
  await screen.findByRole('button', { name: 'Move to My Distro host…' })
  act(() =>
    useWslMoveDialogStore.setState({
      dialog: { stage: 'running', distro: DISTRO, selected: [], progress: null, cancel: 'idle' }
    })
  )
  expect(move()).toBeNull()
  expect(screen.getByText(/A move into My Distro is already running/)).toBeTruthy()
  act(() => {
    useWslMoveDialogStore.setState({ dialog: { stage: 'closed' } })
    useAppStore.setState({
      wslHostStatuses: {
        'wsl:my distro': {
          environmentId: 'wsl:my distro',
          distro: DISTRO,
          state: 'closed',
          detail: null,
          removalPending: true
        }
      }
    })
  })
  expect(move()).toBeNull()
  expect(screen.getByRole('button', { name: 'Open WSL hosts settings' })).toBeTruthy()
})

/** What a pane is told when main refuses its terminal, through the real transport. */
async function refusedTerminalError(): Promise<string> {
  const spawn = vi.fn(async () => {
    throw new Error(
      `Error invoking remote method 'pty:spawn': WslBridgeOfflineError: ${wslBridgeOfflineMessage(DISTRO)}`
    )
  })
  const subscribe = () => () => {}
  vi.stubGlobal('api', {
    ...window.api,
    pty: { spawn, onData: subscribe, onExit: subscribe, onReplay: subscribe }
  })
  const onError = vi.fn<(message: string) => void>()
  await createIpcPtyTransport({ worktreeId: WORKTREE }).connect({ url: '', callbacks: { onError } })
  expect(onError).toHaveBeenCalledOnce()
  return onError.mock.calls[0]![0]
}

it('says a refused terminal in the reader’s words, with no issue to file', async () => {
  show(<TerminalErrorToast error={await refusedTerminalError()} onDismiss={() => {}} />)
  expect(screen.getByText(/^Projects in My Distro opened from Windows are offline/)).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'file an issue' })).toBeNull()
  await act(async () => {})
})

it('hides only the refusal the strip explains, and nothing without a strip', async () => {
  const refusal = await refusedTerminalError()
  function PaneError({ error }: { error: string }): React.JSX.Element {
    return <pre>{useErrorBesideWslBridgeOfflineStrip(WORKTREE, error) ?? 'hidden'}</pre>
  }
  const errors = (
    <>
      <PaneError error={refusal} />
      <PaneError error={`${refusal}\nShell exited with code 3`} />
      <PaneError error={wslBridgeOfflineMessage('Debian')} />
    </>
  )
  const shown = () => [...document.querySelectorAll('pre')].map((pre) => pre.textContent)
  const view = show(errors)
  expect(shown()[0]).toBe(refusal)
  view.rerender(
    <TooltipProvider>
      {errors}
      {strip}
    </TooltipProvider>
  )
  await screen.findByRole('button', { name: 'Move to My Distro host…' })
  expect(shown()).toEqual([
    'hidden',
    'Shell exited with code 3',
    expect.stringContaining("WSL_BRIDGE_OFFLINE 'Debian'")
  ])
})

it('offers no Retry for a file while its project is offline', () => {
  const file = (
    <EditorFileLoadErrorView message={wslBridgeOfflineMessage(DISTRO)} onRetry={() => {}} />
  )
  show(file)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  act(() => useAppStore.setState({ wslBridgeOffline: false }))
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
})

it('offers Move in the workspace menu before the distro has a host', async () => {
  show(
    <DropdownMenu open>
      <DropdownMenuContent>
        <WslMoveProjectMenuItem repo={repo} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to My Distro host…' }))
  expect(moveWslBridgeDistro).toHaveBeenCalledWith(DISTRO, { kind: 'repo', id: 'repo-1' })
})

it('marks the card only where no project header does', async () => {
  const card = (markInHeader: boolean) => (
    <WorktreeCardWslBridgeOfflineBadge
      repo={repo}
      worktree={{ id: WORKTREE, path: PATH }}
      markInHeader={markInHeader}
    />
  )
  const view = show(card(true))
  expect(screen.queryByRole('button', { name: /Offline: opened from Windows/ })).toBeNull()
  view.rerender(<TooltipProvider>{card(false)}</TooltipProvider>)
  expect(await screen.findByRole('button', { name: /Offline: opened from Windows/ })).toBeTruthy()
})
