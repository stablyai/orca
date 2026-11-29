import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  RuntimeEnvironmentStatus,
  RuntimeHostBlockedReason
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import { RuntimeServerRow } from './runtime-server-row'

// Servers whose update entry was checked before the host refused this pairing.
type Scene = {
  id: string
  phase: 'available' | 'failed'
  blockedReason: RuntimeHostBlockedReason
}

const SCENES: Scene[] = [
  { id: 'example-replaced', phase: 'available', blockedReason: 'server-replaced' },
  { id: 'example-replaced-failed', phase: 'failed', blockedReason: 'server-replaced' }
]

function environment(scene: Scene, index: number): PublicKnownRuntimeEnvironment {
  return {
    id: scene.id,
    name: scene.id,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: `${scene.id}-ws`,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: `ws://192.0.2.${index + 60}:6768`
      }
    ],
    preferredEndpointId: `${scene.id}-ws`
  }
}

function entry(scene: Scene): RemoteServerUpdateEntry {
  return {
    environmentId: scene.id,
    name: scene.id,
    phase: scene.phase,
    currentVersion: '1.8.0',
    targetVersion: '1.9.0',
    progress: null,
    runtimeId: `${scene.id}-runtime`,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: scene.phase === 'failed' ? 'Download failed' : null,
    clientVersion: '1.9.0'
  }
}

function refused(scene: Scene): RuntimeEnvironmentStatus {
  return {
    snapshot: {
      environmentId: scene.id,
      pairingRevision: 1,
      sequence: 2,
      checkedAt: 2,
      status: null,
      verification: 'blocked',
      blockedReason: scene.blockedReason,
      transport: 'disconnected'
    },
    status: null,
    checkedAt: 2
  }
}

const refusedDetails: RuntimeHostDetails = {
  status: 'error',
  runtimeStatus: null,
  compatibility: null,
  error: null
}

function rows(scenes: Scene[]): ReturnType<typeof defineFixture>['render'] {
  return () => (
    <div className="divide-y divide-border rounded-lg border border-border bg-card">
      {scenes.map((scene, index) => (
        <RuntimeServerRow
          key={scene.id}
          environment={environment(scene, index)}
          details={refusedDetails}
          isActive={false}
          remoteUpdate={entry(scene)}
          remoteServerUpdatesRunning={false}
          connecting={false}
          switching={false}
          disconnecting={false}
          removing={false}
          isBusy={false}
          onOpenUpdate={() => {}}
          onDisconnect={() => {}}
          onConnect={() => {}}
          onRemove={() => {}}
        />
      ))}
    </div>
  )
}

function fixture(scenes: Scene[], width: number): ReturnType<typeof defineFixture> {
  return defineFixture({
    width,
    store: {
      runtimeStatusByEnvironmentId: new Map(scenes.map((scene) => [scene.id, refused(scene)]))
    },
    render: rows(scenes)
  })
}

export const refusedUpdate = fixture(SCENES, 720)
export const narrowestRefusedUpdate = fixture(SCENES, 248)

// Re-pair stays the row's action; its ⋯ menu is where Update used to linger.
const REVOKED: Scene = { id: 'example-revoked', phase: 'failed', blockedReason: 'access-revoked' }
export const revokedUpdateMenu = defineFixture({
  width: 720,
  store: { runtimeStatusByEnvironmentId: new Map([[REVOKED.id, refused(REVOKED)]]) },
  render: rows([REVOKED]),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label^="More actions"]')?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: 'mouse'
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
})
