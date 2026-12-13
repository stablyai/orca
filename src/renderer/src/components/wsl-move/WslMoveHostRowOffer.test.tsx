// @vitest-environment happy-dom
// After a move, a bridge project whose folder is already another project on the host stays behind
// (host-path-conflict). The host row must not keep offering a move that would take nothing.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WslMoveHostRowOffer } from './WslMoveHostRowOffer'
import { wslBridgeMovableProjectCount } from './wsl-bridge-move-prompt-eligibility'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function repo(id: string, path: string, executionHostId?: Repo['executionHostId']): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {})
  }
}

const hostId = toRuntimeExecutionHostId('wsl-ubuntu')

function showRow(repos: Repo[]): void {
  useAppStore.setState({
    repos,
    wslHostStatuses: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count reads only environmentId, distro and state.
      'wsl-ubuntu': { environmentId: 'wsl-ubuntu', distro: 'Ubuntu', state: 'ready' } as never
    }
  })
  render(<WslMoveHostRowOffer distro="Ubuntu" />)
}

describe('the Move offer on a WSL host row', () => {
  it('offers a move for a bridge project the move would take', () => {
    showRow([repo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj')])

    expect(screen.getByTestId('wsl-move-host-offer').textContent).toContain('1 project')
  })

  it("hides when the only bridge project's folder is already a project on the host", () => {
    showRow([
      repo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj'),
      repo('moved', '/home/me/proj', hostId)
    ])

    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })
})

describe('wslBridgeMovableProjectCount with mapped drives', () => {
  it("counts a project saved under a drive mapped into the distro's share", () => {
    const catalog = {
      repos: [repo('mapped', 'W:\\proj')],
      folders: [],
      settings: null
    }

    expect(wslBridgeMovableProjectCount(catalog, 'Ubuntu', new Set())).toBe(0)
    expect(
      wslBridgeMovableProjectCount(catalog, 'Ubuntu', new Set(), [
        { letter: 'W', share: '\\\\wsl.localhost\\Ubuntu\\home\\me' }
      ])
    ).toBe(1)
  })
})
