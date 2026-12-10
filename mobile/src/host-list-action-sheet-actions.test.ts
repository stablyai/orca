import { expect, it, vi } from 'vitest'
import {
  floatingWorkspaceSupportFromStatus,
  getHostListActionSheetActions
} from './host-list-action-sheet-actions'
import { mobileSessionRouteTarget } from './session/mobile-session-route'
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

it('offers the shell on a host whose floating terminal setting is off, not on one that predates it', () => {
  // Headless orcad reports false by default yet still opens the floating selector.
  expect(floatingWorkspaceSupportFromStatus({ floatingWorkspaceEnabled: false })).toBe('supported')
  expect(floatingWorkspaceSupportFromStatus({ floatingWorkspaceEnabled: true })).toBe('supported')
  expect(floatingWorkspaceSupportFromStatus({})).toBe('unsupported')
  expect(floatingWorkspaceSupportFromStatus(null)).toBe('unsupported')
})

it('hides Open terminal on a host that cannot open the floating selector', () => {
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

it('opens the shell standalone with a fresh-terminal request, so Back returns to Home', () => {
  const target = mobileSessionRouteTarget({
    hostId: 'host-1',
    worktreeId: 'global-floating-terminal',
    executionHost: 'runtime:studio',
    standalone: true,
    newTerminal: true
  })
  expect(target.params).toMatchObject({
    standalone: '1',
    executionHost: 'runtime:studio',
    worktreeId: 'global-floating-terminal'
  })
  expect(target.params.newTerminal).toMatch(/.+/)
  expect(mobileSessionRouteTarget({ hostId: 'h', worktreeId: 'w' }).params).not.toHaveProperty(
    'newTerminal'
  )
})
