// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import WslRuntimeRetiredNotices from './WslRuntimeRetiredNotices'

const toastInfo = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { info: toastInfo, error: vi.fn() } }))

const repo: Repo = {
  id: 'cloned',
  path: 'C:\\code\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 1
}
let ackRetiredNotices: ReturnType<typeof vi.fn<(repoIds: readonly string[]) => Promise<void>>>

beforeEach(() => {
  toastInfo.mockReset()
  ackRetiredNotices = vi.fn<(repoIds: readonly string[]) => Promise<void>>(async () => {})
  vi.stubGlobal('api', {
    runtimeEnvironments: { wslHosts: {} },
    wslDriveProject: { ackRetiredNotices }
  })
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/tmp/fixture-home'),
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' },
      // Queued by main, whichever path added the repo (here a clone the renderer didn't start).
      wslRuntimeRetiredNoticeRepoIds: ['cloned', 'still-cloning']
    },
    repos: [repo],
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice reads only id and orcadDeployment.
      {
        id: 'env-ubuntu',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
      } as never
    ],
    runtimeEnvironmentCatalogHydrated: false,
    wslHostsAcceptNewWork: true,
    wslHostServerFiles: 'unknown'
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('waits for the host catalog, offers the host folder, and acknowledges only what it showed', () => {
  render(<WslRuntimeRetiredNotices />)
  // Before hosts load, the offer could be missed, so nothing shows yet.
  expect(toastInfo).not.toHaveBeenCalled()

  act(() =>
    useAppStore.setState({ runtimeEnvironmentCatalogHydrated: true, wslHostServerFiles: 'present' })
  )
  expect(toastInfo).toHaveBeenCalledTimes(1)
  expect(toastInfo.mock.calls[0][1].action.label).toBe('Keep on C:\\, run agents in Ubuntu')
  // The repo still cloning isn't shown, so it isn't acknowledged: main keeps it queued.
  expect(ackRetiredNotices).toHaveBeenCalledWith(['cloned'])
})
