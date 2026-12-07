import { toast } from 'sonner'
import { intentPresentation } from '@/lib/browser/workspace/workspace-browser-tab-presentation'
import { parseAppSshPtyId } from '../../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { parseRoutableExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  parseRemoteRuntimePtyId,
  isRemoteRuntimePtyId
} from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { useAppStore } from '@/store/index'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import type { RuntimeTerminalShow } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { createBrowserLinkHostMatcher } from '@/lib/browser/navigation/browser-link-owner'
import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { canOpenRemoteLinkInWorkspaceBrowser } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import {
  buildHttpLinkActions,
  httpLinkActionDestinationsFor,
  openRoutedHttpLink
} from '@/lib/browser/navigation/http-link-destinations'
import type {
  HttpLinkActionChoice,
  LinkActionContext,
  HttpLinkDestination,
  HttpLinkActionDestinations
} from '@/lib/browser/navigation/http-link-destinations'
import { captureLinkActionContext } from '@/lib/links/preferences/link-action-context'
import {
  canRememberLinkChoice,
  rememberOnAdmission
} from '@/lib/links/preferences/link-remember-choice'
import {
  httpLinkModeForLink,
  plainClickDestinationsFor,
  usesHttpLinkMode
} from '@/lib/links/preferences/http-link-mode'
import type { DashboardCard } from '../../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type {
  HttpLinkAdmission,
  HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'

export type DashboardPreviewLinkSource = Pick<
  DashboardCard,
  'worktreeId' | 'executionHostId' | 'tabId' | 'leafId'
> & { ptyId: string }

function isDashboardPreviewSourceBound(source: DashboardPreviewLinkSource): boolean {
  const state = useAppStore.getState()
  return Boolean(
    source.leafId &&
    state.tabsByWorktree[source.worktreeId]?.some((tab) => tab.id === source.tabId) &&
    state.terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId?.[source.leafId] === source.ptyId &&
    state.ptyIdsByTabId[source.tabId]?.includes(source.ptyId)
  )
}

export function dashboardPreviewDiscoveryRoute(
  source: DashboardPreviewLinkSource,
  displayed: DashboardPreviewLinkSource | undefined,
  url: string,
  onForegroundOpen?: () => void
) {
  if (
    displayed?.ptyId !== source.ptyId ||
    displayed.worktreeId !== source.worktreeId ||
    displayed.executionHostId !== source.executionHostId ||
    displayed.tabId !== source.tabId ||
    displayed.leafId !== source.leafId ||
    !isDashboardPreviewSourceBound(source)
  ) {
    return null
  }
  const route = dashboardPreviewHttpActions(source, url, onForegroundOpen)
  return route ? { sourceOwner: route.owner, destinations: route.destinations } : null
}

async function readLivePreviewPty(
  source: DashboardPreviewLinkSource
): Promise<{ ptyId: string; incarnationId?: string | null } | null> {
  const remote = getRemoteRuntimePtyOwner(source.ptyId)
  try {
    if (!remote) {
      return !isRemoteRuntimePtyId(source.ptyId) && (await window.api.pty.hasPty(source.ptyId))
        ? { ptyId: source.ptyId }
        : null
    }
    const { terminal } = await callRuntimeRpc<{ terminal: RuntimeTerminalShow }>(
      remote.target,
      'terminal.show',
      { terminal: remote.terminal },
      { timeoutMs: 5_000 }
    )
    if (
      terminal.handle !== remote.terminal ||
      !terminal.connected ||
      (terminal.verdict && terminal.verdict !== 'live') ||
      !terminal.ptyId
    ) {
      return null
    }
    return { ptyId: terminal.ptyId, incarnationId: terminal.incarnationId }
  } catch {
    return null
  }
}

type DashboardHttpActions = ReturnType<typeof buildHttpLinkActions> & {
  owner: HttpLinkSourceOwner
  canOpen: boolean
  destinations: HttpLinkActionDestinations
  open: (
    destination: HttpLinkDestination | undefined,
    inSourceGroup?: boolean,
    choice?: HttpLinkActionChoice
  ) => void
  /** Desktop: the click-time capture and whether a plain-click chooser may offer Remember. */
  rememberEligible: boolean
  openDiscovery: (
    destination: HttpLinkDestination,
    onAdmission: (outcome: HttpLinkAdmission) => void,
    isSourceCurrent: () => boolean,
    capturedContext: LinkActionContext
  ) => void
}

export function dashboardPreviewHttpActions(
  source: DashboardPreviewLinkSource,
  url: string,
  onForegroundOpen?: () => void
): DashboardHttpActions | null {
  const state = useAppStore.getState()
  const host = parseRoutableExecutionHostId(source.executionHostId)
  if (!host) {
    return null
  }
  const ssh = parseAppSshPtyId(source.ptyId)
  if (
    source.ptyId.startsWith('ssh:') &&
    (!ssh || host.kind !== 'ssh' || ssh.connectionId !== host.targetId)
  ) {
    return null
  }
  const qualified = resolveOwner(state, { workspaceId: source.worktreeId, hostId: host.id })
  const endpoint = qualified.kind === 'resolved' ? qualified.owner.endpoint : null
  const remote = parseRemoteRuntimePtyId(source.ptyId)
  if (isRemoteRuntimePtyId(source.ptyId)) {
    if (
      !remote?.environmentId ||
      endpoint?.kind !== 'environment' ||
      remote.environmentId !== endpoint.environmentId
    ) {
      return null
    }
  } else if (host.kind === 'runtime' || endpoint?.kind === 'environment') {
    return null
  }
  const owner: HttpLinkSourceOwner =
    endpoint?.kind === 'environment'
      ? { kind: 'runtime', runtimeEnvironmentId: endpoint.environmentId }
      : host.kind === 'ssh'
        ? { kind: 'ssh', connectionId: host.targetId }
        : { kind: 'local' }
  const route = resolveWorktreeOperationRoute(state, source.worktreeId)
  const matchesHost = createBrowserLinkHostMatcher(state, source.worktreeId, host.id)
  const canOpen = Boolean(
    onForegroundOpen &&
    qualified.kind === 'resolved' &&
    !(endpoint?.kind === 'environment' && qualified.owner.at !== 'local') &&
    route?.executionHostId &&
    matchesHost(route.executionHostId) &&
    getWorkspaceClientCreationActionPolicy(state, source.worktreeId)['managed-browser'].state ===
      'enabled' &&
    (owner.kind === 'local' || canOpenRemoteLinkInWorkspaceBrowser(state, source.worktreeId, owner))
  )
  // The preview has no middle-click route, so its one order is the plain-click order.
  const destinations = canOpen
    ? plainClickDestinationsFor(
        httpLinkActionDestinationsFor(state.settings, owner, true, url, source.worktreeId)
      )
    : { primary: 'system' as const }
  // Captured when the chooser is built at click; desktop only.
  const actionContext = usesHttpLinkMode()
    ? captureLinkActionContext(source.worktreeId, source.tabId)
    : undefined
  const rememberEligible = Boolean(
    actionContext &&
    canRememberLinkChoice({
      plainClick: true,
      mode: httpLinkModeForLink(state.settings, destinations),
      destinations,
      actionContext
    })
  )
  const open = (
    destination: HttpLinkDestination | undefined,
    inSourceGroup = false,
    choice?: HttpLinkActionChoice,
    discovery?: {
      onAdmission: (outcome: HttpLinkAdmission) => void
      isSourceCurrent: () => boolean
      capturedContext: LinkActionContext
    }
  ): void => {
    const target = destination ?? destinations.primary
    // Only an eligible chooser saves, whatever the caller passes.
    const onAdmission =
      discovery?.onAdmission ?? (rememberEligible ? rememberOnAdmission(target, choice) : undefined)
    const current = dashboardPreviewHttpActions(source, url, onForegroundOpen)
    if (!current || (destination === 'orca' && !current.canOpen)) {
      onAdmission?.('refused')
      toast.error(intentPresentation({ kind: 'url' }, url).error)
      return
    }
    openRoutedHttpLink(url, {
      worktreeId: source.worktreeId,
      sourceTabId: source.tabId,
      sourceOwner: owner,
      forceDestination: destination ?? current.destinations.primary,
      ...(inSourceGroup ? { openInSourceGroup: true } : {}),
      ...(actionContext ? { actionContext: discovery?.capturedContext ?? actionContext } : {}),
      ...(discovery ? { isSourceCurrent: discovery.isSourceCurrent } : {}),
      ...(onAdmission ? { onAdmission } : {}),
      onBrowserOpenComplete: ({ pageId, background }) => {
        if (!pageId || background || !onForegroundOpen) {
          return
        }
        const latest = useAppStore.getState()
        const group = latest.groupsByWorktree[source.worktreeId]?.find(
          (g) => g.id === latest.activeGroupIdByWorktree[source.worktreeId]
        )
        const tab = latest.unifiedTabsByWorktree[source.worktreeId]?.find(
          (t) => t.id === group?.activeTabId && t.contentType === 'browser'
        )
        const browser = latest.browserTabsByWorktree[source.worktreeId]?.find(
          (b) => b.id === tab?.entityId
        )
        if (
          latest.activeView === 'terminal' &&
          latest.activeWorktreeId === source.worktreeId &&
          matchesHost(latest.activeWorkspaceExecutionHostId) &&
          browser?.activePageId === pageId
        ) {
          onForegroundOpen()
        }
      }
    })
  }
  return {
    owner,
    canOpen,
    destinations,
    open,
    rememberEligible,
    openDiscovery: (destination, onAdmission, isSourceCurrent, capturedContext) => {
      const isLatest = beginLinkOpenRequest()
      void readLivePreviewPty(source).then((before) => {
        if (!before || !isLatest() || !isSourceCurrent()) {
          onAdmission('superseded')
          return
        }
        open(destination, false, undefined, {
          isSourceCurrent,
          capturedContext,
          onAdmission: (outcome) => {
            if (outcome !== 'admitted' || !isSourceCurrent()) {
              onAdmission(outcome === 'admitted' ? 'superseded' : outcome)
              return
            }
            void readLivePreviewPty(source).then((after) =>
              onAdmission(
                after?.ptyId === before.ptyId &&
                  after.incarnationId === before.incarnationId &&
                  isSourceCurrent()
                  ? 'admitted'
                  : 'superseded'
              )
            )
          }
        })
      })
    },
    ...buildHttpLinkActions(
      destinations,
      (destination, choice) => open(destination, false, choice),
      canOpen
        ? {
            worktreeId: source.worktreeId,
            sourceTabId: source.tabId,
            sourceOwner: owner,
            url,
            openInSourceGroup: () => open('orca', true)
          }
        : undefined
    )
  }
}
