// #72824: a distro that stopped between a call's running read and its no-boot connect showed the
// gate's internal "background request" refusal in the pane instead of the stopped host's Start.
import { expect, it, vi } from 'vitest'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'
import { WslDistroNotRunningError } from '../orcad/wsl-orcad-connection-errors'

const ENVIRONMENT_ID = 'wsl:ubuntu-72824'

function port(afterRefusal: 'stopped' | 'unreachable') {
  const reachability = vi
    .fn()
    .mockResolvedValueOnce('unreachable')
    .mockResolvedValueOnce(afterRefusal)
  const publishStopped = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a reconnect reads
  const value = {
    record: { environmentId: ENVIRONMENT_ID, distro: 'Ubuntu' },
    connector: {
      reachability,
      isSettling: () => false,
      connect: vi.fn(async () => {
        throw new WslDistroNotRunningError('Ubuntu')
      })
    },
    deps: {
      isEnabled: () => true,
      hasServerFiles: () => true,
      userDataPath: () => '/tmp',
      deferUntilRunning: () => {}
    },
    retireConnectionChange: () => {},
    publishStopped,
    removing: new Set<string>(),
    parked: new Set<string>(),
    isVisible: () => true,
    readyGeneration: () => 1,
    wake: true
  } as unknown as WslHostRuntimeCallPort
  return { value, publishStopped }
}

it('parks the host as stopped when the no-boot connect finds the distro stopped', async () => {
  const { value, publishStopped } = port('stopped')
  await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)).rejects.toThrow(
    'Ubuntu is stopped. To start it, click Start or open a new terminal in one of its projects.'
  )
  expect(publishStopped).toHaveBeenCalledOnce()
  expect(value.parked.has(ENVIRONMENT_ID)).toBe(true)
})

it('refuses as not connected, without parking, when the distro still reads running', async () => {
  const { value, publishStopped } = port('unreachable')
  await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)).rejects.toThrow(
    'The WSL host Ubuntu isn’t connected.'
  )
  expect(publishStopped).not.toHaveBeenCalled()
})
