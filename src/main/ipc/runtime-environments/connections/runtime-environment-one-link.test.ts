import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../../shared/orca-profiles/orca-profiles'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { initializeActiveTeamProfile } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  noteOneLinkHostCapabilities,
  remoteRuntimeOneLinkAllowed
} from './runtime-environment-one-link'
import { releaseRemoteRuntimeOneLink } from './runtime-environment-relay-link'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  remoteRuntimeOneLinkFor,
  setRemoteRuntimeOneLink
} from '../../../../shared/remote-runtime/control/remote-runtime-one-link'
import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { bindPairedTeammateView } from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'

afterEach(() => {
  vi.unstubAllEnvs()
  // Test files share this process: leave no signed-in account behind.
  initializeActiveTeamProfile('/orca-one-link', createDefaultLocalOrcaProfile(1))(undefined)
})

const credential = { kind: 'token' as const, deviceToken: 'token' }
const direct: PairedRuntimeConnection = {
  endpoint: 'ws://127.0.0.1:6768',
  hostPublicKeyB64: 'key',
  credential
}
const relay: PairedRuntimeConnection = {
  ...direct,
  endpoint: runtimeRelayEndpoint({
    v: 1,
    directorUrl: 'https://relay.test',
    cellUrl: 'https://cell.test',
    assignmentEpoch: 1,
    relayHostId: 'H'.repeat(16),
    e2eeFraming: 2,
    inviteToken: 'I'.repeat(43),
    inviteExpiresAt: 4_102_444_800_000
  })
}

function signInWithRelayOneLink(on: boolean): void {
  const cloud = {
    userId: 'user_r',
    cloudProfileId: 'cloud_r',
    email: 'r@example.test',
    linkedAt: 1
  }
  initializeActiveTeamProfile('/orca-one-link', { ...createDefaultLocalOrcaProfile(1), cloud })({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: { flags: on ? { 'relay.oneLink': true } : {}, refreshedAt: 1 }
  })
}

const allowed = () => ({
  relay: remoteRuntimeOneLinkAllowed('env-relay', relay),
  direct: remoteRuntimeOneLinkAllowed('env-direct', direct),
  wsl: remoteRuntimeOneLinkAllowed('wsl:Ubuntu', direct)
})

it('decides one link: off by default, the cloud flag for Relay hosts only, the local kill over all', () => {
  vi.stubEnv('ORCA_TEST_REMOTE_RUNTIME_ONE_LINK', '')
  vi.stubEnv('ORCA_DISABLE_REMOTE_RUNTIME_ONE_LINK', '')
  signInWithRelayOneLink(false)
  expect(allowed()).toEqual({ relay: false, direct: false, wsl: false })

  signInWithRelayOneLink(true)
  expect(allowed()).toEqual({ relay: true, direct: false, wsl: false })

  signInWithRelayOneLink(false)
  vi.stubEnv('ORCA_TEST_REMOTE_RUNTIME_ONE_LINK', '1')
  // A WSL host's open browser pane socket is what holds it awake: never one link.
  expect(allowed()).toEqual({ relay: true, direct: true, wsl: false })

  signInWithRelayOneLink(true)
  vi.stubEnv('ORCA_DISABLE_REMOTE_RUNTIME_ONE_LINK', '1')
  expect(allowed()).toEqual({ relay: false, direct: false, wsl: false })
})

it('keeps a paired Relay host’s own link beside the owner’s views of teammates there', () => {
  // The owner's computer paired to Desk over Relay; one view of Maya's workspace, one of Bob's.
  const desk: KnownRuntimeEnvironment = {
    id: 'desk',
    name: 'Desk',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'relay',
    endpoints: [
      {
        id: 'relay',
        kind: 'websocket',
        label: 'Relay',
        endpoint: relay.endpoint,
        deviceToken: 'token',
        publicKeyB64: 'key'
      }
    ]
  }
  const views = ['acct-maya', 'acct-bob'].map((accountId) => {
    const key = personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'ivy', accountId })
    bindPairedTeammateView(key, desk.id)
    return { ...desk, id: teammateViewOwner(key) }
  })
  const claim = (environment: KnownRuntimeEnvironment) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry only keeps and hands back each host's link; nothing here calls it.
    const control = { name: environment.id } as unknown as RemoteRuntimeSharedControlConnection
    noteOneLinkHostCapabilities(
      environment.id,
      getPreferredPairedRuntimeConnection(environment),
      [],
      () => control
    )
  }
  const linkOf = (environment: KnownRuntimeEnvironment) =>
    remoteRuntimeOneLinkFor(getPreferredPairedRuntimeConnection(environment))
  try {
    claim(desk)
    // A view's first call, before its own link: never the desk's plain one.
    expect(linkOf(views[0])).toBeNull()
    claim(views[0])
    claim(views[1])
    expect(linkOf(desk)).toEqual({ name: desk.id })
    expect(linkOf(views[0])).toEqual({ name: views[0].id })
    expect(linkOf(views[1])).toEqual({ name: views[1].id })

    // A view closing leaves the desk's and the other view's links.
    releaseRemoteRuntimeOneLink(views[0].id)
    expect(linkOf(desk)).toEqual({ name: desk.id })
    expect(linkOf(views[1])).toEqual({ name: views[1].id })
  } finally {
    for (const environment of [desk, ...views]) {
      releaseRemoteRuntimeOneLink(environment.id)
    }
  }
})

it('does not reuse a saved server link for a different environment with identical pairing data', () => {
  const desk: KnownRuntimeEnvironment = {
    id: 'server-a',
    name: 'Desk',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'direct',
    endpoints: [
      {
        id: 'direct',
        kind: 'websocket',
        label: 'Direct',
        endpoint: direct.endpoint,
        deviceToken: 'token',
        publicKeyB64: 'key'
      }
    ]
  }
  const other = { ...desk, id: 'server-b' }
  const first = getPreferredPairedRuntimeConnection(desk)
  const second = getPreferredPairedRuntimeConnection(other)
  expect(first.localEnvironmentId).toBe('server-a')
  expect(second.localEnvironmentId).toBe('server-b')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry only hands back each link.
  const control = { name: desk.id } as unknown as RemoteRuntimeSharedControlConnection
  try {
    setRemoteRuntimeOneLink(desk.id, first, () => control)
    expect(remoteRuntimeOneLinkFor(first)).toBe(control)
    expect(remoteRuntimeOneLinkFor(second)).toBeNull()
  } finally {
    releaseRemoteRuntimeOneLink(desk.id)
  }
})
