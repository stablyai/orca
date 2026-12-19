import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  showWslRuntimeRetiredNotice,
  wslRuntimeRetiredNoticeHost
} from './wsl-runtime-retired-notice'

const toastInfo = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { info: toastInfo } }))

const repo = { path: 'C:\\code\\app', displayName: 'app' }
type Environment = Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>
const ubuntuHost: Environment = {
  id: 'env-ubuntu',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
}

function deps() {
  return {
    servesWindowsDriveFolders: vi.fn(() => null),
    addRepoPath: vi.fn(async () => null),
    onUpdateRequired: vi.fn()
  }
}

beforeEach(() => toastInfo.mockReset())

describe('the WSL host behind a retired WSL default', () => {
  it("is the default distro's host, only while hosts take new work", () => {
    expect(wslRuntimeRetiredNoticeHost([ubuntuHost], 'ubuntu', true)).toEqual({
      id: 'env-ubuntu',
      distro: 'Ubuntu'
    })
    // Main refuses adds while hosts are off or blocked, so none is offered.
    expect(wslRuntimeRetiredNoticeHost([ubuntuHost], 'Ubuntu', false)).toBeNull()
    expect(wslRuntimeRetiredNoticeHost([ubuntuHost], 'Debian', true)).toBeNull()
    // A WSL default with no distro names no host.
    expect(wslRuntimeRetiredNoticeHost([ubuntuHost], null, true)).toBeNull()
  })
})

describe('the notice after a drive add under a WSL default', () => {
  it('offers to keep the folder on C:\\ and run agents on the host, only on click', async () => {
    const injected = deps()
    showWslRuntimeRetiredNotice({
      repo,
      host: { id: 'env-ubuntu', distro: 'Ubuntu' },
      deps: injected
    })
    const [title, options] = toastInfo.mock.calls[0]
    expect(title).toBe('app runs on Windows')
    expect(options.action.label).toBe('Keep on C:\\, run agents in Ubuntu')
    // The body describes the pin that happened, not the trade-offs of the offer.
    expect(options.description).toBe(
      "Quibo doesn't run projects stored on Windows drives in WSL anymore, so this project's Git, terminals and agents run on Windows. To run agents in Ubuntu too, add the folder to Ubuntu as well."
    )
    expect(injected.addRepoPath).not.toHaveBeenCalled()

    options.action.onClick()
    await vi.waitFor(() =>
      expect(injected.addRepoPath).toHaveBeenCalledWith('/mnt/c/code/app', 'folder', {
        runtimeEnvironmentId: 'env-ubuntu',
        allowWindowsDrive: true,
        displayName: 'app'
      })
    )
  })

  it('without a host, still tells the user, with how to get one', () => {
    showWslRuntimeRetiredNotice({ repo, host: null, deps: deps() })
    const [title, options] = toastInfo.mock.calls[0]
    expect(title).toBe('app runs on Windows')
    expect(options.action).toBeUndefined()
    expect(options.description).toBe(
      'To run agents in WSL, add the project on its WSL host instead.'
    )
  })

  it('names each project, so stacked notices say which folder each offer adds', () => {
    const host = { id: 'env-ubuntu', distro: 'Ubuntu' }
    showWslRuntimeRetiredNotice({ repo, host, deps: deps() })
    showWslRuntimeRetiredNotice({
      repo: { path: 'C:\\code\\api', displayName: 'api' },
      host,
      deps: deps()
    })
    expect(toastInfo.mock.calls.map(([title]) => title)).toEqual([
      'app runs on Windows',
      'api runs on Windows'
    ])
  })
})
