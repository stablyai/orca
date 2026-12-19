// @vitest-environment happy-dom
// STA-25539: a right-click on a D: workspace asked main for the drive's mapping, which can launch a
// drive classifier, on machines with no WSL host at all.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WslMoveProjectMenuItem } from './WslMoveProjectMenuItem'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only path and the host ids.
const repo = (path: string) => ({ id: 'r', path, displayName: 'r', addedAt: 0 }) as unknown as Repo

const ubuntuHost = {
  id: 'wsl:ubuntu',
  name: 'Ubuntu',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
}

function rightClick(path: string, environments: unknown[]): ReturnType<typeof vi.fn> {
  // No share answered: no item renders, so the menu needs no dropdown around it.
  const mappedDrives = vi.fn(async (letters: string[]) =>
    letters.map((letter) => ({ letter, share: null }))
  )
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { ...window.api?.runtimeEnvironments, wslHosts: {} },
    wslDriveProject: { mappedDrives }
  })
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only experimentalWslHosts.
    settings: { ...useAppStore.getState().settings, experimentalWslHosts: true } as never,
    wslHostsAcceptNewWork: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only orcadDeployment.
    runtimeEnvironments: environments as never
  })
  render(<WslMoveProjectMenuItem repo={repo(path)} />)
  return mappedDrives
}

describe('the Move item on a workspace row menu', () => {
  it('asks main nothing about a D: workspace when no WSL host is registered', async () => {
    const mappedDrives = rightClick('D:\\code\\app', [])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mappedDrives).not.toHaveBeenCalled()
  })

  it('asks nothing about C:, which no share maps', async () => {
    const mappedDrives = rightClick('C:\\code\\app', [ubuntuHost])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mappedDrives).not.toHaveBeenCalled()
  })

  // E:, as the store keeps a letter's answer for a minute across these renders.
  it("asks for an E: drive's mapping once a WSL host is registered", async () => {
    const mappedDrives = rightClick('E:\\code\\app', [ubuntuHost])
    await vi.waitFor(() => expect(mappedDrives).toHaveBeenCalledWith(['E']))
  })
})
