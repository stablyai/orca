// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { hasManagedSshTwin } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadManagedRuntimeStatus } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import type { ManagedServerCatalog } from '../managed-servers/use-managed-server-catalog'
import type { ManagedServerLifecycle } from '../managed-servers/use-managed-server-lifecycle'
import { RuntimeServerList } from './runtime-server-list'
import { RuntimeServerRow } from './runtime-server-row'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const READY_DETAILS: RuntimeHostDetails = {
  status: 'ready',
  runtimeStatus: null,
  compatibility: { kind: 'ok', clientProtocolVersion: 1, serverProtocolVersion: 1 },
  error: null
}

function sshManagedEnv(
  id: string,
  overrides: Partial<PublicKnownRuntimeEnvironment> = {}
): PublicKnownRuntimeEnvironment {
  return publicRuntimeEnvironment({
    id,
    name: id,
    hostKeyFingerprint: 'fp-shared',
    orcadDeployment: {
      sshTargetId: `ssh-${id}`,
      sshTargetGeneration: 1,
      localPort: 59360,
      remotePort: 6768
    },
    ...overrides
  })
}

function createManagedLifecycle(
  overrides: Partial<ManagedServerLifecycle> = {}
): ManagedServerLifecycle {
  return {
    status: null,
    statusError: null,
    recovery: null,
    busy: null,
    confirmingStop: false,
    confirmingForget: false,
    confirmingRestore: false,
    confirmingForceUpdate: null,
    setConfirmingForceUpdate: vi.fn(),
    setConfirmingStop: vi.fn(),
    setConfirmingForget: vi.fn(),
    setConfirmingRestore: vi.fn(),
    loadStatus: vi.fn(async () => {}),
    run: vi.fn(async () => {}),
    ...overrides
  }
}

function createManagedCatalog(api?: ManagedOrcadPreloadApi): ManagedServerCatalog {
  return {
    api,
    targets: [],
    emptyTargets: [],
    pending: [],
    loadFailed: false,
    resumingId: null,
    reload: async () => {},
    resume: async () => {}
  }
}

function stubManagedOrcadApi(
  getStatus: ManagedOrcadPreloadApi['getStatus']
): ManagedOrcadPreloadApi {
  const unavailable = (): never => {
    throw new Error('Unexpected managed Orca API call in test')
  }
  return {
    deploy: unavailable,
    getStatus,
    update: unavailable,
    rollback: unavailable,
    recover: unavailable,
    restart: unavailable,
    reclaimStaleLock: unavailable,
    stop: unavailable,
    cancelStop: unavailable,
    forget: unavailable,
    linkSshAccess: unavailable,
    unlinkSshAccess: unavailable,
    convertSshHost: unavailable,
    listPendingMigrations: async () => [],
    previewDeltaMove: unavailable,
    moveDelta: unavailable,
    keepServerVersion: unavailable,
    allowMoveLeavingBehind: unavailable
  }
}

function openRowMenu(serverName: string): void {
  const trigger = screen.getByRole('button', { name: `More actions for ${serverName}` })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
}

describe('hasManagedSshTwin', () => {
  it('returns false for a solo SSH-managed server', () => {
    const solo = sshManagedEnv('master')
    expect(hasManagedSshTwin([solo], solo.id)).toBe(false)
  })

  it('returns true only when another SSH-managed entry shares the same host key fingerprint', () => {
    const primary = sshManagedEnv('master-a', { hostKeyFingerprint: 'fp-1' })
    const twin = sshManagedEnv('master-b', { hostKeyFingerprint: 'fp-1' })
    const otherHost = sshManagedEnv('other', { hostKeyFingerprint: 'fp-2' })
    const manualSameKey = publicRuntimeEnvironment({
      id: 'manual-copy',
      name: 'manual-copy',
      hostKeyFingerprint: 'fp-1'
    })

    expect(hasManagedSshTwin([primary, twin, otherHost], primary.id)).toBe(true)
    expect(hasManagedSshTwin([primary, twin, otherHost], twin.id)).toBe(true)
    expect(hasManagedSshTwin([primary, twin, otherHost], otherHost.id)).toBe(false)
    expect(hasManagedSshTwin([primary, manualSameKey], primary.id)).toBe(false)
    expect(hasManagedSshTwin([primary, manualSameKey], manualSameKey.id)).toBe(false)
  })

  it('returns false when hostKeyFingerprint is missing', () => {
    const a = sshManagedEnv('a', { hostKeyFingerprint: undefined })
    const b = sshManagedEnv('b', { hostKeyFingerprint: undefined })
    expect(hasManagedSshTwin([a, b], a.id)).toBe(false)
  })

  it('prefers backend-computed hasManagedSshTwin even when hostKeyFingerprint spellings differ', () => {
    const padded = sshManagedEnv('master-padded', {
      hostKeyFingerprint: 'fp-padded',
      hasManagedSshTwin: true
    })
    const unpadded = sshManagedEnv('master-unpadded', {
      hostKeyFingerprint: 'fp-unpadded',
      hasManagedSshTwin: true
    })
    const backendFalse = sshManagedEnv('master-false', {
      hostKeyFingerprint: 'fp-same',
      hasManagedSshTwin: false
    })
    const sibling = sshManagedEnv('master-sibling', { hostKeyFingerprint: 'fp-same' })

    expect(hasManagedSshTwin([padded, unpadded], padded.id)).toBe(true)
    expect(hasManagedSshTwin([padded, unpadded], unpadded.id)).toBe(true)
    expect(hasManagedSshTwin([backendFalse, sibling], backendFalse.id)).toBe(false)
  })
})

describe('RuntimeServerRow removal menu', () => {
  it('hides Remove for a solo SSH-managed server while keeping Stop', () => {
    const env = sshManagedEnv('master')
    const onRemove = vi.fn()
    render(
      <TooltipProvider>
        <RuntimeServerRow
          environment={env}
          details={READY_DETAILS}
          isActive={false}
          remoteUpdate={undefined}
          remoteServerUpdatesRunning={false}
          connecting={false}
          switching={false}
          disconnecting={false}
          removing={false}
          isBusy={false}
          managed={createManagedLifecycle()}
          onConnect={vi.fn()}
          onDisconnect={vi.fn()}
          onRemove={onRemove}
        />
      </TooltipProvider>
    )

    openRowMenu('master')
    expect(screen.getByRole('menuitem', { name: 'Stop…' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Remove…' })).toBeNull()
  })

  it('keeps Forget and hides Remove when a solo SSH-managed server is unreachable', () => {
    const env = sshManagedEnv('master')
    render(
      <TooltipProvider>
        <RuntimeServerRow
          environment={env}
          details={READY_DETAILS}
          isActive={false}
          remoteUpdate={undefined}
          remoteServerUpdatesRunning={false}
          connecting={false}
          switching={false}
          disconnecting={false}
          removing={false}
          isBusy={false}
          managed={createManagedLifecycle({ statusError: 'Host unreachable' })}
          onConnect={vi.fn()}
          onDisconnect={vi.fn()}
          onRemove={vi.fn()}
        />
      </TooltipProvider>
    )

    openRowMenu('master')
    expect(screen.getByRole('menuitem', { name: 'Stop…' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Forget…' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Remove…' })).toBeNull()
  })

  it('omits trailing separator when a solo SSH-managed server has no managed lifecycle menu', () => {
    const env = sshManagedEnv('master')
    render(
      <TooltipProvider>
        <RuntimeServerRow
          environment={env}
          details={READY_DETAILS}
          isActive={false}
          remoteUpdate={undefined}
          remoteServerUpdatesRunning={false}
          connecting={false}
          switching={false}
          disconnecting={false}
          removing={false}
          isBusy={false}
          managed={null}
          onConnect={vi.fn()}
          onDisconnect={vi.fn()}
          onRemove={vi.fn()}
        />
      </TooltipProvider>
    )

    openRowMenu('master')
    expect(screen.queryByRole('menuitem', { name: 'Remove…' })).toBeNull()
    const menu = screen.getByRole('menu')
    expect(menu.lastElementChild?.getAttribute('role')).not.toBe('separator')
  })

  it('offers Remove for redundant SSH-managed twins and for non-managed servers in RuntimeServerList', async () => {
    const twinA = sshManagedEnv('master-a', { hostKeyFingerprint: 'fp-twin' })
    const twinB = sshManagedEnv('master-b', { hostKeyFingerprint: 'fp-twin' })
    const soloManaged = sshManagedEnv('solo-managed', { hostKeyFingerprint: 'fp-solo' })
    const manual = publicRuntimeEnvironment({
      id: 'manual-server',
      name: 'manual-server',
      hostKeyFingerprint: 'fp-solo'
    })
    const onRemove = vi.fn()
    const managedStatus: OrcadManagedRuntimeStatus = {
      environmentId: 'master-a',
      sshTargetId: 'ssh-master-a',
      activeVersion: '1.4.310',
      activeAppVersion: '1.4.310',
      previousVersion: null,
      activatedAt: null,
      rollbackAvailable: false,
      availableUpdate: null,
      deferredUpdate: null,
      migration: null,
      recovery: null,
      terminals: {
        liveSessions: 0,
        startedSinceActivation: 0,
        daemonProtocolVersion: 1
      }
    }
    const api = stubManagedOrcadApi(async ({ selector }) => ({
      ...managedStatus,
      environmentId: selector,
      sshTargetId: `ssh-${selector}`
    }))

    render(
      <TooltipProvider>
        <RuntimeServerList
          environments={[twinA, twinB, soloManaged, manual]}
          detailsByEnvironmentId={{
            [twinA.id]: READY_DETAILS,
            [twinB.id]: READY_DETAILS,
            [soloManaged.id]: READY_DETAILS,
            [manual.id]: READY_DETAILS
          }}
          activeRuntimeEnvironmentId={null}
          remoteServerUpdates={new Map()}
          remoteServerUpdatesRunning={false}
          connectingId={null}
          switchingValue={null}
          disconnectingId={null}
          removingId={null}
          isBusy={false}
          managedCatalog={createManagedCatalog(api)}
          onConnect={vi.fn()}
          onDisconnect={vi.fn()}
          onRemove={onRemove}
          onMakeDefault={vi.fn()}
          onCheckForUpdates={vi.fn()}
          onRecheck={vi.fn()}
          rechecking={false}
          onChanged={vi.fn()}
        />
      </TooltipProvider>
    )
    await act(async () => {})

    // Solo SSH-managed server paired alongside a manual server with the same host key:
    // the managed entry has no managed SSH twin, so only Stop is offered (no broken Remove).
    openRowMenu('solo-managed')
    expect(screen.getByRole('menuitem', { name: 'Stop…' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Remove…' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

    // Manual server keeps Remove.
    openRowMenu('manual-server')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove…' }))
    expect(onRemove).toHaveBeenCalledWith(manual)

    // Redundant SSH-managed twin keeps Remove so the extra pairing can be dropped without stopping the server.
    openRowMenu('master-a')
    expect(screen.getByRole('menuitem', { name: 'Stop…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove…' }))
    expect(onRemove).toHaveBeenCalledWith(twinA)
  })
})
