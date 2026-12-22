import { describe, expect, it } from 'vitest'
import type { SidebarHostOption } from '../../worktree-list/controls/sidebar-host-options'
import { addRepoOpenTargetHostId } from './add-repo-open-target-host'

function host(
  id: SidebarHostOption['id'],
  overrides: Partial<SidebarHostOption> = {}
): SidebarHostOption {
  return {
    id,
    label: id,
    detail: '',
    kind: 'runtime',
    health: 'available',
    presence: 'configured',
    ...overrides
  }
}

const local = host('local', { kind: 'local', health: 'local', presence: 'local' })
const dropped = host('runtime:dropped')
const contextual = host('runtime:contextual')
const wslDefault = host('runtime:wsl', { wslDistro: 'Ubuntu' })
const hosts = [local, dropped, contextual, wslDefault]

function target(
  picks: Partial<Record<'preferredHost' | 'defaultHost' | 'defaultWslHost', SidebarHostOption>>
): string | null {
  return addRepoOpenTargetHostId({
    preferredHost: undefined,
    defaultHost: undefined,
    defaultWslHost: undefined,
    focusedHost: local,
    pairedWebRuntimeHost: undefined,
    selectableHosts: hosts,
    isWebClient: false,
    ...picks
  })
}

describe('addRepoOpenTargetHostId', () => {
  it('opens on the host the dialog was opened for, over the contextual and WSL defaults', () => {
    expect(
      target({ preferredHost: dropped, defaultHost: contextual, defaultWslHost: wslDefault })
    ).toBe(dropped.id)
  })

  it('opens on the contextual host over the WSL default', () => {
    expect(target({ defaultHost: contextual, defaultWslHost: wslDefault })).toBe(contextual.id)
  })

  it('opens on the WSL default over the focused host', () => {
    expect(target({ defaultWslHost: wslDefault })).toBe(wslDefault.id)
  })

  it('opens on the focused host without a WSL default', () => {
    expect(target({})).toBe(local.id)
  })
})
