import { expect, it, vi } from 'vitest'
import { getHostListActionSheetActions } from './host-list-action-sheet-actions'
import type { HostProfile } from './host-catalog/host-profile'
import type { Translate } from './i18n/mobile-i18n'

const host: HostProfile = {
  id: 'host-1',
  name: 'orca-ha',
  endpoint: 'ws://127.0.0.1:6768',
  deviceToken: 'token',
  publicKeyB64: 'key',
  lastConnected: 0
}
const t: Translate = (_key, fallback, vars) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(vars?.[name] ?? ''))

function sheet(overrides: Partial<Parameters<typeof getHostListActionSheetActions>[0]> = {}) {
  return getHostListActionSheetActions({
    host,
    state: 'connected',
    hasEverConnected: true,
    onDismiss: vi.fn(),
    onReconnect: vi.fn(),
    onDisconnect: vi.fn(),
    onDiagnostics: vi.fn(),
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    floatingWorkspace: 'supported',
    relayServers: [],
    onOpenTerminal: vi.fn(),
    t,
    ...overrides
  })
}

it('disables Open terminal on an offline host with a hint', () => {
  const open = sheet({ state: 'disconnected', floatingWorkspace: 'pending' }).find(
    (action) => action.id === 'openTerminal'
  )
  expect(open).toMatchObject({ disabled: true, hint: 'Connect to open a terminal' })
})

it('hides Open terminal when the host turned the floating workspace off', () => {
  expect(sheet({ floatingWorkspace: 'unsupported' }).some((a) => a.id === 'openTerminal')).toBe(
    false
  )
})

it('opens relayed servers through their execution host', () => {
  const onOpenTerminal = vi.fn()
  const actions = sheet({
    onOpenTerminal,
    relayServers: [
      {
        hostId: 'runtime:studio',
        label: 'mac-studio',
        relay: 'ready',
        floatingWorkspace: 'supported'
      },
      { hostId: 'runtime:nas', label: 'nas', relay: 'update-needed', floatingWorkspace: 'pending' },
      { hostId: 'runtime:off', label: 'off', relay: 'ready', floatingWorkspace: 'unsupported' }
    ]
  })
  const studio = actions.find((a) => a.id === 'openTerminal:runtime:studio')
  studio?.onPress()
  expect(onOpenTerminal).toHaveBeenCalledWith('host-1', 'runtime:studio')
  expect(actions.find((a) => a.id === 'openTerminal:runtime:nas')).toMatchObject({
    disabled: true,
    hint: 'Update nas to open a terminal'
  })
  expect(actions.some((a) => a.id === 'openTerminal:runtime:off')).toBe(false)
  actions.find((a) => a.id === 'openTerminal')?.onPress()
  expect(onOpenTerminal).toHaveBeenLastCalledWith('host-1')
})
