import { useState, useSyncExternalStore } from 'react'
import { Globe, Monitor, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { recomputeOn } from '@/lib/recompute-on'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import {
  BROWSER_CLIENT_HOSTED_REMOTE_SETTINGS_TARGET_ID,
  BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID
} from '@/components/settings/navigation/settings-navigation-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/browser/workspace/ssh-workspace-browser-route-eligibility'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import {
  useClientHostViewer,
  type ClientHostViewerAnswer
} from '@/runtime/browser/client-hosting/use-client-host-viewer'
import type { Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

function useRuntimeHostLabel(environmentId: string | null): string | null {
  const t = useTranslate()
  const hostId = environmentId === null ? null : toRuntimeExecutionHostId(environmentId)
  const relayedHost = useSyncExternalStore(subscribeRelayedWslHosts, () => relayedWslHostOf(hostId))
  return useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    // The label reads the relayed hosts' list outside the store.
    recomputeOn([relayedHost], () =>
      hostId === null ? null : selectExecutionHostDisplayLabel(state, hostId, { t })
    )
  )
}

/** Use the shared globe slot to expose egress location because local and remotely routed pages otherwise look identical. */
function EgressIndicatorButton({
  icon,
  egress,
  description,
  detail,
  statusNote,
  quickAction,
  settingsSectionId
}: {
  icon: React.ReactNode
  egress: 'ssh' | 'local' | 'remote'
  description: string
  detail: string
  statusNote?: string
  quickAction?: { label: string; onClick: () => void }
  settingsSectionId: string
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  return (
    <Popover modal={false} open={open} onOpenChange={setOpen}>
      {/* Why: suppress the hover tooltip while the popover is open — both anchor below the icon and would overlap. */}
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
              aria-label={description}
              data-testid="ssh-egress-indicator"
              data-egress={egress}
              // Why: the address bar form focuses its input on any press/click inside it.
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              {icon}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={8}>
          {description}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        className="w-72 p-3"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="text-sm font-medium break-words text-foreground">{description}</div>
        <div className="mt-1 text-xs leading-5 break-words text-muted-foreground">{detail}</div>
        {statusNote ? (
          <div
            role="note"
            className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
            />
            <span>{statusNote}</span>
          </div>
        ) : null}
        <div
          className={cn(
            'flex items-center justify-between gap-2',
            statusNote || quickAction ? 'mt-2 border-t border-border/60 pt-2' : 'mt-1.5'
          )}
        >
          <Button
            type="button"
            variant="link"
            size="inlineText"
            className="shrink-0"
            data-testid="ssh-egress-indicator-settings"
            onClick={() => {
              setOpen(false)
              openSettingsTarget({
                pane: 'browser',
                repoId: null,
                sectionId: settingsSectionId
              })
              openSettingsPage()
            }}
          >
            {t('browser.sshEgress.settingsLink', 'Routing settings')}
          </Button>
          {quickAction ? (
            <Button
              type="button"
              variant="link"
              size="inlineText"
              className="min-w-0 shrink"
              data-testid="ssh-egress-indicator-use-host"
              onClick={() => {
                setOpen(false)
                quickAction.onClick()
              }}
            >
              <span className="truncate">{quickAction.label}</span>
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Egress for desktop browser pages in local and remote workspaces. */
export function SshEgressIndicator({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const executionHostId = useAppStore((s) => getExecutionHostIdForWorktree(s, worktreeId))
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const browserSshWorkspaceRoutingEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingEnabled
  )
  const browserSshWorkspaceRoutingDisabledTargetIds = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingDisabledTargetIds
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const host = parseExecutionHostId(executionHostId)
  const runtimeLabel = useRuntimeHostLabel(host?.kind === 'runtime' ? host.environmentId : null)
  const routeEligibility = resolveSshWorkspaceBrowserRouteEligibility(
    executionHostId,
    { browserSshWorkspaceRoutingEnabled, browserSshWorkspaceRoutingDisabledTargetIds },
    runtimeEnvironments
  )
  const targetId = routeEligibility?.targetId
  const routed = routeEligibility?.eligible ?? false
  const hostLabel =
    host?.kind === 'runtime'
      ? runtimeLabel
      : targetId
        ? (getHostSettingOverride(
            { hostSettingOverrides },
            toSshExecutionHostId(targetId),
            'displayLabel'
          ) ??
          sshTargetLabels.get(targetId) ??
          targetId)
        : null
  if (hostLabel === null) {
    return <Globe className="size-3.5 shrink-0 text-muted-foreground" />
  }
  const globalDisabled = browserSshWorkspaceRoutingEnabled === false
  const hostDisabled =
    targetId != null && browserSshWorkspaceRoutingDisabledTargetIds?.includes(targetId) === true
  const showQuickUseHost =
    !routed && routeEligibility != null && targetId != null && hostDisabled && !globalDisabled
  return (
    <EgressIndicatorButton
      icon={routed ? <Server className="size-3.5" /> : <Monitor className="size-3.5" />}
      egress={routed ? 'ssh' : 'local'}
      description={
        routed
          ? t('browser.sshEgress.routedTooltip', 'Browsing through {{value0}}', {
              value0: hostLabel
            })
          : routeEligibility
            ? t('browser.sshEgress.localSshTitle', 'Browsing from this device')
            : t('browser.sshEgress.localTooltip', 'Browsing from this device, not {{value0}}', {
                value0: hostLabel
              })
      }
      detail={
        routed
          ? t('browser.sshEgress.routedDetail', 'Traffic and DNS route through {{value0}}.', {
              value0: hostLabel
            })
          : routeEligibility
            ? t('browser.sshEgress.localSshDetail', "Uses this device's network, not {{value0}}.", {
                value0: hostLabel
              })
            : t('browser.sshEgress.localDetail', 'Pages load from this machine and its network.')
      }
      statusNote={
        !routed && routeEligibility
          ? t('browser.sshEgress.localSshAgentControlPaused', 'Agent browser control paused.')
          : undefined
      }
      quickAction={
        showQuickUseHost
          ? {
              label: t('browser.sshEgress.useHost', 'Use {{value0}}', { value0: hostLabel }),
              onClick: () => {
                const current =
                  useAppStore.getState().settings?.browserSshWorkspaceRoutingDisabledTargetIds ?? []
                if (!current.includes(targetId)) {
                  return
                }
                void appStoreActions.updateSettings({
                  browserSshWorkspaceRoutingDisabledTargetIds: current.filter(
                    (id) => id !== targetId
                  )
                })
              }
            }
          : undefined
      }
      settingsSectionId={
        routeEligibility
          ? BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID
          : BROWSER_CLIENT_HOSTED_REMOTE_SETTINGS_TARGET_ID
      }
    />
  )
}

/** A teammate's page sends only loopback through the shared host (browserRouteProxyBypassRules); null while unknown. */
function remoteRuntimeEgressCopy(
  t: Translate,
  args: {
    presentation: 'client-hosted' | 'streamed'
    viewer: ClientHostViewerAnswer
    hostLabel: string
  }
): { description: string; detail: string } | null {
  const value = { value0: args.hostLabel }
  if (args.presentation === 'streamed') {
    return {
      description: t('browser.remoteEgress.streamedTooltip', 'Browsing on {{value0}}', value),
      detail: t(
        'browser.remoteEgress.streamedDetail',
        'The page runs on the remote host and streams to this device.'
      )
    }
  }
  if (args.viewer === 'unknown') {
    return null
  }
  if (args.viewer === 'teammate') {
    return {
      description: t(
        'browser.remoteEgress.teammateTooltip',
        'Browsing localhost through {{value0}}',
        value
      ),
      detail: t(
        'browser.remoteEgress.teammateDetail',
        'The page renders on this device. Localhost pages go through the shared host; other sites load from your network.'
      )
    }
  }
  return {
    description: t(
      'browser.remoteEgress.clientHostedTooltip',
      'Browsing through {{value0}}',
      value
    ),
    detail: t(
      'browser.remoteEgress.clientHostedDetail',
      'The page renders on this device. Network traffic and DNS go through the remote host.'
    )
  }
}

/** Remote-runtime browser pages: client-hosted (renders here) or streamed from the host. */
export function RemoteRuntimeEgressIndicator({
  runtimeEnvironmentId,
  presentation
}: {
  runtimeEnvironmentId: string
  presentation: 'client-hosted' | 'streamed'
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useRuntimeHostLabel(runtimeEnvironmentId) ?? runtimeEnvironmentId
  const clientHosted = presentation === 'client-hosted'
  const viewer = useClientHostViewer(runtimeEnvironmentId, clientHosted)
  const copy = remoteRuntimeEgressCopy(t, { presentation, viewer, hostLabel })
  if (!copy) {
    // Where traffic goes depends on whose host this is; claim nothing until that is known.
    return <Server className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return (
    <EgressIndicatorButton
      icon={<Server className="size-3.5" />}
      egress="remote"
      description={copy.description}
      detail={copy.detail}
      settingsSectionId={BROWSER_CLIENT_HOSTED_REMOTE_SETTINGS_TARGET_ID}
    />
  )
}
