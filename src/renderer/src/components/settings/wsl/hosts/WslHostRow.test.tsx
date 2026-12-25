// @vitest-environment happy-dom
// QA: after an empty replacement the record is done, and the row showed no status line, so the
// "weren't found" line and its Remove never appeared.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE,
  ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslMoveOrchestratorRecord } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { buildSidebarHostOptions } from '../../../sidebar/worktree-list/controls/sidebar-host-options'
import { TooltipProvider } from '../../../ui/tooltip'
import { useWslMoveOrchestratorStatus } from '../../../wsl-move/wsl-move-orchestrator-status'
import { WslHostRow, type WslHostRowProps } from './WslHostRow'

const openWslMoveDialog = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../wsl-move/wsl-move-dialog-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openWslMoveDialog
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useWslMoveOrchestratorStatus.setState({ records: {}, choicesLoaded: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
  openWslMoveDialog.mockClear()
})

const done = (
  projects: NonNullable<WslMoveOrchestratorRecord['newDistroProjects']>['projects']
): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: { kind: 'done', migrationId: 'm0' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer: null,
  newDistroProjects: { projects }
})

function renderRow(
  record: WslMoveOrchestratorRecord | null,
  rowProps: Partial<WslHostRowProps> = {}
) {
  useWslMoveOrchestratorStatus.setState({
    records: record ? { ubuntu: record } : {},
    choicesLoaded: true
  })
  const props = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only id, name and the distro.
    environment: {
      id: 'wsl:ubuntu',
      name: 'Ubuntu',
      orcadDeployment: { distro: 'Ubuntu' }
    } as unknown as WslHostRowProps['environment'],
    status: undefined,
    unavailableLabel: null,
    acceptsNewWork: true,
    connectingId: null,
    confirmingForceId: null,
    setConfirmingForceId: () => {},
    connect: async () => {},
    onRestart: () => {},
    onRemove: () => {},
    connectOnLaunch: false,
    onConnectOnLaunchChange: null,
    ...rowProps
  } satisfies WslHostRowProps
  return render(
    <TooltipProvider>
      <WslHostRow {...props} />
    </TooltipProvider>
  )
}

describe("a WSL host row while the user's own move waits for its host", () => {
  const waiting = (state: WslMoveOrchestratorRecord['state']): WslMoveOrchestratorRecord => ({
    distro: 'Ubuntu',
    state,
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    userAsked: true,
    userAskedAt: 0
  })
  const refused = {
    kind: 'backoff',
    nextAttemptAt: 1,
    reason: 'wsl_move_host_unavailable',
    error: 'no server'
  } as const

  it('keeps the move, why its host did not connect, and Check again in view', () => {
    renderRow(waiting(refused), { connectOnLaunch: true })
    expect(screen.getByText('no server')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
  })

  const hostIn = (state: 'connecting' | 'failed', detail: string | null = null) => ({
    status: { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state, detail }
  })

  it('asks for no Check again while the host connects', () => {
    for (const state of [{ kind: 'pending' } as const, refused]) {
      renderRow(waiting(state), hostIn('connecting'))
      expect(screen.queryByTestId('wsl-move-orchestrator-status')).toBeNull()
      cleanup()
    }
  })

  it("gives the reason once when the host's own status has it too", () => {
    renderRow(waiting(refused), hostIn('failed', 'no server'))
    expect(document.body.textContent?.split('no server')).toHaveLength(2)
    expect(screen.getByTestId('wsl-move-orchestrator-status').textContent).toContain('no server')
  })

  it('leaves the failed command out of the reason', () => {
    const raw = 'Command "mkdir -p "$HOME/.orca"" failed (exit 1): mkdir: Permission denied'
    for (const record of [waiting(refused), null]) {
      renderRow(record, hostIn('failed', raw))
      expect(document.body.textContent).toContain('mkdir: Permission denied')
      expect(document.body.textContent).not.toContain('Command "')
      cleanup()
    }
  })

  it('does not blame Connect on launch for a try that failed on a connected host', () => {
    renderRow(
      waiting({ kind: 'backoff', nextAttemptAt: 1, reason: 'wsl_move_pause_failed', retries: 1 })
    )
    const line = screen.getByTestId('wsl-move-orchestrator-status').textContent
    expect(line).toContain("didn't work")
    expect(line).not.toContain('Connect on launch')
  })

  it('names Connect on launch, not work that was busy before, until the host connects', () => {
    const busy = waiting({
      kind: 'deferred',
      rechecks: 0,
      blockers: [{ kind: 'process-running', ids: ['p'], actions: ['wait'] }]
    })
    renderRow(busy)
    const line = () => screen.getByTestId('wsl-move-orchestrator-status').textContent
    expect(line()).toContain('Connect on launch is off')
    expect(screen.queryByRole('button', { name: 'Show terminal' })).toBeNull()
    cleanup()
    renderRow(busy, {
      status: { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'ready', detail: null }
    })
    expect(line()).toContain('still busy')
  })
})

describe('a WSL host row after Move to host on a replaced distro', () => {
  it('shows the projects its host could not re-take on a done record', () => {
    renderRow(
      done([{ kind: 'repo', id: 'p2', name: 'p2', path: '/home/qa/p2', folder: 'missing' }])
    )
    expect(screen.getByText("1 project wasn't found in the new Ubuntu: p2")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove from Orca' })).toBeTruthy()
  })

  it('shows nothing for a done record once every project was handled', () => {
    renderRow(
      done([
        {
          kind: 'repo',
          id: 'p2',
          name: 'p2',
          path: '/home/qa/p2',
          folder: 'missing',
          removed: true
        }
      ])
    )
    expect(screen.queryByTestId('wsl-move-not-found')).toBeNull()
  })
})

// #53572: Move lived only in the row's overflow menu, so users with legacy projects never found it.
describe('a WSL host row with projects still opened from Windows', () => {
  const repo = (id: string, path: string) => ({
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0
  })

  it("shows a Move button counting the distro's legacy projects, which opens the move", () => {
    useAppStore.setState({
      repos: [
        repo('a', '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'),
        repo('b', '\\\\wsl$\\ubuntu\\home\\me\\b'),
        repo('other', '\\\\wsl.localhost\\Debian\\home\\me\\c'),
        repo('win', 'C:\\code\\d')
      ]
    })
    renderRow(null)
    expect(screen.getByText("2 projects open this distro's files from Windows.")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move projects…' }))
    expect(openWslMoveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ distro: 'Ubuntu', only: undefined })
    )
  })

  it.each<[string, Partial<WslHostRowProps>, string]>([
    ['no project opens the distro from Windows', {}, '\\\\wsl.localhost\\Debian\\home\\me\\a'],
    ['new work is paused', { acceptsNewWork: false }, '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'],
    [
      'an SSH host started its server',
      {
        status: {
          environmentId: 'wsl:ubuntu',
          distro: 'Ubuntu',
          state: 'ready',
          detail: null,
          deferredUpdate: {
            candidateVersion: '2.0.0',
            code: ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
            reason: 'not a WSL host',
            forceable: false
          }
        }
      },
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'
    ],
    [
      'its server lacks the distro’s id',
      {
        status: {
          environmentId: 'wsl:ubuntu',
          distro: 'Ubuntu',
          state: 'ready',
          detail: null,
          deferredUpdate: {
            candidateVersion: '2.0.0',
            code: ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE,
            reason: 'no id',
            forceable: false
          }
        }
      },
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'
    ],
    [
      'the host is unavailable',
      { unavailableLabel: 'Unavailable' },
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'
    ]
  ])('shows no Move button when %s', (_name, rowProps, path) => {
    useAppStore.setState({ repos: [repo('a', path)] })
    renderRow(null, rowProps)
    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })

  it('counts a drive-letter project whose drive maps into the distro, as the move preview does', async () => {
    const mappedDrives = vi.fn(async (letters: string[]) =>
      letters.map((letter) => ({
        letter,
        share: letter === 'W' ? '\\\\wsl.localhost\\Ubuntu\\home\\me' : null
      }))
    )
    vi.stubGlobal('api', { ...window.api, wslDriveProject: { mappedDrives } })
    useAppStore.setState({
      repos: [repo('mapped', 'W:\\api'), repo('unmapped', 'V:\\web')]
    })
    renderRow(null)
    expect(
      await screen.findByText("1 project opens this distro's files from Windows.")
    ).toBeTruthy()
    // STA-25539: every cold letter in one ask, so main classifies them in one run.
    expect(mappedDrives).toHaveBeenCalledTimes(1)
    expect([...mappedDrives.mock.calls[0][0]].sort()).toEqual(['V', 'W'])
  })

  it("leaves the footer to a running move's status line", () => {
    useAppStore.setState({ repos: [repo('a', '\\\\wsl.localhost\\Ubuntu\\home\\me\\a')] })
    renderRow({
      ...done([]),
      state: { kind: 'deferred', blockers: [], rechecks: 0 },
      newDistroProjects: undefined
    })
    expect(screen.getByTestId('wsl-move-orchestrator-status')).toBeTruthy()
    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })
})

// A frozen orcad keeps its process, so liveness keeps the host ready while nothing answers.
describe('a ready WSL host whose server stopped answering', () => {
  const ready = {
    environmentId: 'wsl:ubuntu',
    distro: 'Ubuntu',
    state: 'ready',
    detail: null
  } as const
  const setUnanswered = (unanswered: boolean) =>
    act(() =>
      useAppStore.getState().setRuntimeEnvironmentStatus('wsl:ubuntu', {
        status: null,
        checkedAt: 1,
        snapshot: {
          environmentId: 'wsl:ubuntu',
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 1,
          status: null,
          verification: 'unavailable',
          transport: 'disconnected',
          ...(unanswered ? { unanswered: true } : {})
        }
      })
    )

  it('stops saying Connected until it answers, even with an update waiting', () => {
    renderRow(null, {
      status: {
        ...ready,
        deferredUpdate: {
          candidateVersion: '2.0.0',
          code: 'orcad_update_terminal_census_unavailable',
          reason: 'no session count',
          forceable: false
        }
      }
    })
    expect(screen.getByText('Connected')).toBeTruthy()
    setUnanswered(true)
    expect(screen.queryByText('Connected')).toBeNull()
    expect(screen.getByText(/didn’t answer/)).toBeTruthy()
    setUnanswered(false)
    expect(screen.getByText('Connected')).toBeTruthy()
  })

  it('offers no Connect, which would only find the same process running', () => {
    renderRow(null, { status: ready })
    setUnanswered(true)
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
  })

  it('keeps what a stopped distro or an unfinished Remove says', () => {
    renderRow(null, { status: { ...ready, state: 'distro-stopped' } })
    setUnanswered(true)
    expect(screen.getByText('Distro stopped')).toBeTruthy()
    cleanup()
    renderRow(null, { status: { ...ready, removalPending: true } })
    expect(screen.queryByText(/didn’t answer/)).toBeNull()
  })

  it('reads the same in the sidebar', () => {
    setUnanswered(true)
    const [, host] = buildSidebarHostOptions({
      repos: [],
      sshTargetLabels: new Map(),
      settings: null,
      runtimeEnvironments: [
        {
          id: 'wsl:ubuntu',
          name: 'Ubuntu',
          orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
        }
      ],
      runtimeStatusByEnvironmentId: useAppStore.getState().runtimeStatusByEnvironmentId,
      wslHostStatuses: { 'wsl:ubuntu': ready }
    })
    expect(host).toMatchObject({ health: 'error', detail: 'WSL distro · Can’t verify' })
  })
})
