import type { SidebarInputsPart } from '../../sidebar-inputs/sidebar-inputs-part'
import type { AgentWorkersPart } from '../../orchestration/workers/agent-workers-part'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { DelegatedPhone } from '#shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import {
  pendingVmCheckouts,
  publishPendingVmCheckoutRepoChanges
} from '../../../ephemeral-vm/pending-vm-checkouts'
import { createRecipeVmRelayLookups } from '../../mobile-desktop-relay/asleep-recipe-worktree-rows'
import { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from '../../mobile-desktop-relay/on-demand-server-worktree-rows'
import { readRelayHostBotCounts } from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import { RelayedPhoneServers } from '../../mobile-desktop-relay/relayed-phone-servers'
import { RelayedRuntimeClients } from '../../mobile-desktop-relay/relayed-runtime-clients'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeWindowPart } from '../../window-ownership/runtime-window-part'
import type { RuntimeWorkspacesPart } from '../../workspaces/runtime-workspaces-part'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeEventsPart } from '../../events/runtime-events-part'
import { allocateTerminalSubscriptionStreamId } from '../methods/terminal/terminal-subscription-stream-id'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import { relayedPhoneRoster } from './relayed-device-roster'
import { watchProjectWindowRows } from '../../window-ownership/project-window-rows'

type PairedServerRelayHost = {
  userDataPath: string
  identity: Pick<HostPairingIdentity, 'deviceRegistry'>
  nativeChatDefault: (agent: string) => boolean
  savedSessionOf: (hostId: ExecutionHostId) => WorkspaceSessionState | null
  events: Pick<
    RuntimeEventsPart,
    | 'notifyRelayHostRowsChanged'
    | 'notifyRelayHostsChanged'
    | 'notifyWorktreesChangedForRemoteClients'
  >
  sidebar: Pick<SidebarInputsPart, 'ownershipRows' | 'pairedServerRows'>
  workers: Pick<AgentWorkersPart, 'activeWorkspaceContext'>
  workspaces: Pick<
    RuntimeWorkspacesPart,
    'describeRecipeWorkspaceEnvironments' | 'trackRelayedWorkspaceRemoval'
  >
  window: Pick<RuntimeWindowPart, 'windowOwnership'>
  runtime: {
    parts: {
      events: Pick<RuntimeEvents, 'clientEvents'>
      host: Pick<RuntimeHostPart, 'getStatus' | 'peekStore' | 'readMachineName' | 'requireStore'>
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'getExistingOrchestrationDbForReceipts'
      >
      bots: Pick<OrcaRuntimeService['parts']['bots'], 'pairedBotRosters'>
    }
  }
}

/** The servers this computer is paired to, reached by its own phones and paired clients through it. */
export class PairedServerRelay {
  // Why nullable: launch sets both for every runtime process; in-process test servers may not.
  private desktopRelay: MobileDesktopRelay | null = null
  private catalog: MobileRelayHostCatalog | null = null
  private detachServerRows: (() => void) | null = null
  private detachHostChanges: (() => void) | null = null
  private phonesChangeQueued = false
  readonly runtimeClients = new RelayedRuntimeClients()

  constructor(private readonly host: PairedServerRelayHost) {}

  get relay(): MobileDesktopRelay | null {
    return this.desktopRelay
  }

  get hostCatalog(): MobileRelayHostCatalog | null {
    return this.catalog
  }

  detach(): void {
    this.detachServerRows?.()
    this.detachServerRows = null
    this.detachHostChanges?.()
    this.detachHostChanges = null
  }

  // Deferred until the registry has taken the saved list.
  readonly queuePhonesChanged = (): void => {
    if (!this.phonesChangeQueued) {
      this.phonesChangeQueued = true
      queueMicrotask(() => {
        this.phonesChangeQueued = false
        this.desktopRelay?.phonesChanged()
      })
    }
  }

  setHosts(hosts: MobileDesktopRelayHosts | null): void {
    this.desktopRelay?.dispose()
    this.desktopRelay = hosts
      ? new MobileDesktopRelay({
          hosts,
          listPhones: (environmentId) => this.listDevicesFor(environmentId),
          runtimeClients: this.runtimeClients,
          relayedPhoneServers: new RelayedPhoneServers(this.host.userDataPath),
          // Share local stream allocator so relayed ids cannot collide on phone sockets.
          allocateStreamId: allocateTerminalSubscriptionStreamId,
          trackWorkspaceRemoval: (id, sshTargetId) =>
            this.host.workspaces.trackRelayedWorkspaceRemoval(id, sshTargetId),
          nativeChatDefault: (agent) => this.host.nativeChatDefault(agent),
          sourceControlAiSettings: () => this.host.runtime.parts.host.requireStore().getSettings(),
          phoneConnectionMode: (deviceId) =>
            this.host.identity.deviceRegistry?.getMobilePairingConnectionMode(deviceId) ===
            'local-only'
              ? 'local-only'
              : 'automatic',
          prepareBrowserHost: async (host) => {
            if (
              this.host.runtime.parts.host
                .getStatus()
                .capabilities?.includes('browser.screencast.v1')
            ) {
              const placement = await hosts.prepareBrowserHost?.(
                host,
                this.host.runtime.parts.host.requireStore().getSettings()
                  .browserClientHostedRemoteEnabled !== false
              )
              return placement?.kind === 'client' ? placement.browserHostClientId : null
            }
            return null
          }
        })
      : null
    const { ownershipRows, pairedServerRows } = this.host.sidebar
    this.detachServerRows?.()
    this.detachServerRows = hosts
      ? (pairedServerRows?.attach(hosts) ??
        watchProjectWindowRows(this.host.window.windowOwnership, ownershipRows, hosts))
      : null
    this.catalog = hosts
      ? new MobileRelayHostCatalog({
          hosts,
          serverRows: pairedServerRows ?? new OnDemandServerWorktreeRows(hosts),
          hostLabelOverrides: () =>
            getHostDisplayLabelOverrides(this.host.runtime.parts.host.requireStore().getSettings()),
          getWorkspaceSession: this.host.savedSessionOf,
          recipeEnvironmentsFor: (hostId) =>
            this.host.workspaces.describeRecipeWorkspaceEnvironments(hostId),
          ...createRecipeVmRelayLookups(this.host.userDataPath, () =>
            this.host.runtime.parts.host.peekStore()?.getRepos()
          ),
          pendingVmCheckouts: () => pendingVmCheckouts.current(),
          hostBotCounts: () => readRelayHostBotCounts(this.host.runtime)
        })
      : null
    this.detachHostChanges?.()
    const mobileRelayHostCatalog = this.catalog
    const detachers = [
      mobileRelayHostCatalog?.publishListChanges({
        onClientEvent: (listener) =>
          this.host.runtime.parts.events.clientEvents.on(listener, {
            consumesTerminalSideEffects: false
          }),
        changed: () => this.host.events.notifyRelayHostsChanged()
      }),
      mobileRelayHostCatalog?.publishRowChanges((hostId) =>
        this.host.events.notifyRelayHostRowsChanged(hostId)
      ),
      mobileRelayHostCatalog && (() => mobileRelayHostCatalog.disposeProjectCatalogs()),
      // Phones filter pending VM checkouts when they read; a change makes them read again.
      mobileRelayHostCatalog &&
        publishPendingVmCheckoutRepoChanges(pendingVmCheckouts, (repoId) =>
          this.host.events.notifyWorktreesChangedForRemoteClients(repoId)
        )
    ].filter((fn): fn is () => void => Boolean(fn))
    this.detachHostChanges = detachers.length ? () => detachers.forEach((detach) => detach()) : null
    this.host.workers.activeWorkspaceContext.setPairedSource(this.catalog)
  }

  private listPhones(): DelegatedPhone[] | null {
    return relayedPhoneRoster(
      this.host.identity.deviceRegistry,
      this.host.runtime.parts.host.readMachineName()
    )
  }

  // Phones first, so the sync cap never drops a phone for a relayed desktop/web client.
  private listDevicesFor(environmentId: string): DelegatedPhone[] | null {
    const phones = this.listPhones()
    const devices = this.host.identity.deviceRegistry?.listDevices() ?? []
    const name = this.host.runtime.parts.host.readMachineName()
    return phones && [...phones, ...this.runtimeClients.listFor(environmentId, devices, name)]
  }
}
