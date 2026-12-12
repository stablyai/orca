import { expect, it } from 'vitest'
import { wslHostReturnStep } from '@/components/terminal-pane/pty-transport/recovery/wsl/use-wsl-host-return-retry'
import { selectWslHostRefusingUntilReady } from './wsl-host-awaiting-user-connect'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

function state(settingOn: boolean, hostState?: string): never {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only these fields
  return {
    settings: { experimentalWslHosts: settingOn },
    runtimeEnvironments: [{ id: 'wsl-1', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }],
    wslHostStatuses: hostState ? { 'wsl-1': { state: hostState } } : {}
  } as never
}

it('a surface mounted while a switched-off host connects or failed revives its panes on Ready', () => {
  const states: (WslHostConnectionState | undefined)[] = [
    'connecting',
    'failed',
    'reconnecting',
    undefined
  ]
  for (const hostState of states) {
    const refused = selectWslHostRefusingUntilReady(state(false, hostState), 'wsl-1')
    expect(refused).toBe(true)
    const armed = wslHostReturnStep(null, 'wsl-1', hostState, refused).armedFor
    expect(wslHostReturnStep(armed, 'wsl-1', 'ready', false).returned).toBe(true)
  }
})

it('does not arm with the switch on or once the host is Ready', () => {
  expect(selectWslHostRefusingUntilReady(state(true, 'connecting'), 'wsl-1')).toBe(false)
  expect(selectWslHostRefusingUntilReady(state(false, 'ready'), 'wsl-1')).toBe(false)
})
