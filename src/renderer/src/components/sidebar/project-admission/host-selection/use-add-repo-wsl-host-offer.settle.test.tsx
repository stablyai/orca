// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { StrictMode, useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useAddRepoHostChangeReset } from './use-add-repo-host-change-reset'
import { useAddRepoWslHostOffer } from './use-add-repo-wsl-host-offer'

const resolve = vi.hoisted(() => ({ settle: (_path: string | null): void => {} }))
vi.mock('./wsl-mapped-drive-path', () => ({
  resolveWslMappedDrivePath: () =>
    new Promise<string | null>((done) => {
      resolve.settle = done
    })
}))
// A Windows machine where an offer is possible, so the add waits on main resolving the drive.
vi.mock('./wsl-host-offer', () => ({
  existingWslHostOfferFor: () => null,
  readExistingWslHosts: () => [],
  readWslHostOfferGate: () => ({ gateOpen: true, settingOn: false, dismissed: false }),
  shouldOfferWslHost: () => true,
  wslHostOfferFor: () => null
}))

type Hosts = { selectedHostId: ExecutionHostId | null; requestedHostId: ExecutionHostId }
const LOCAL = LOCAL_EXECUTION_HOST_ID
const WSL_HOST = toRuntimeExecutionHostId('wsl')

function renderOffer(initial: Hosts) {
  return renderHook(
    (hosts: Hosts) =>
      useAddRepoWslHostOffer(
        true,
        {
          ...hosts,
          handleSelectAddProjectHost: async () => true,
          handleConnectAddProjectHost: async () => true
        },
        null
      ),
    { initialProps: initial }
  )
}

describe('a dropped folder while the add dialog host settles', () => {
  it('is not held when the selected host settles during the drive resolve', async () => {
    const hook = renderOffer({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    const held = hook.result.current.offer('C:\\repo', 'local_folder_picker')
    // The local host goes pending and comes back; nobody chose a host.
    hook.rerender({ selectedHostId: null, requestedHostId: LOCAL })
    hook.rerender({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    await act(async () => resolve.settle(null))
    expect(await held).toBe(false)
  })

  it('is not held when its effects re-run with the same host (StrictMode)', async () => {
    // The real drop's sequence: the dropped-path effect offers on mount, then effects re-run.
    let held: Promise<boolean> | null = null
    renderHook(
      () => {
        const { offer } = useAddRepoWslHostOffer(
          true,
          {
            selectedHostId: LOCAL,
            requestedHostId: LOCAL,
            handleSelectAddProjectHost: async () => true,
            handleConnectAddProjectHost: async () => true
          },
          null
        )
        useEffect(() => {
          held ??= offer('C:\\repo', 'local_folder_picker')
        }, [offer])
      },
      { wrapper: StrictMode }
    )
    await act(async () => resolve.settle(null))
    expect(await held).toBe(false)
  })

  it('is superseded when the user chooses another host during the resolve', async () => {
    const hook = renderOffer({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    const held = hook.result.current.offer('C:\\repo', 'local_folder_picker')
    hook.rerender({ selectedHostId: WSL_HOST, requestedHostId: WSL_HOST })
    await act(async () => resolve.settle(null))
    expect(await held).toBe(true)
  })

  it('tells the host-scoped reset a settle apart from a host choice', () => {
    const onResetHostScopedState = vi.fn()
    const initialProps: Hosts = { selectedHostId: LOCAL, requestedHostId: LOCAL }
    const hook = renderHook(
      (hosts: Hosts) =>
        useAddRepoHostChangeReset({
          isOpen: true,
          ...hosts,
          onResetClosed: () => {},
          onResetHostScopedState
        }),
      { initialProps }
    )
    hook.rerender({ selectedHostId: null, requestedHostId: LOCAL })
    expect(onResetHostScopedState).toHaveBeenLastCalledWith({ settled: true })
    hook.rerender({ selectedHostId: WSL_HOST, requestedHostId: WSL_HOST })
    expect(onResetHostScopedState).toHaveBeenLastCalledWith({ settled: false })
  })
})
