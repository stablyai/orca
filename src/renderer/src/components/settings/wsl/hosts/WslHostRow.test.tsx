// @vitest-environment happy-dom
// QA: after an empty replacement the record is done, and the row showed no status line, so the
// "weren't found" line and its Remove never appeared.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { TooltipProvider } from '../../../ui/tooltip'
import { useWslMoveOrchestratorStatus } from '../../../wsl-move/wsl-move-orchestrator-status'
import { WslHostRow, type WslHostRowProps } from './WslHostRow'

afterEach(() => {
  cleanup()
  useWslMoveOrchestratorStatus.setState({ records: {}, choicesLoaded: false })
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

function renderRow(record: WslMoveOrchestratorRecord) {
  useWslMoveOrchestratorStatus.setState({ records: { ubuntu: record }, choicesLoaded: true })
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
    onConnectOnLaunchChange: null
  } satisfies WslHostRowProps
  return render(
    <TooltipProvider>
      <WslHostRow {...props} />
    </TooltipProvider>
  )
}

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
