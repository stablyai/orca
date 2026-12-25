import { Bot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import {
  useDetectedAgents,
  type AgentDetectionTarget
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useTranslate } from '@/i18n/use-translate'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAgentHealth } from './use-agent-health'
import { buildAgentReadiness, shouldShowAgentReadiness } from './agent-readiness'
import { getOverallAgentConnectionState } from './agent-health-presentation'
import {
  AgentStatusPanel,
  agentReadinessDotClass,
  agentReadinessStateLabel
} from './AgentStatusPanel'
import { resolveClaudeStatusAccountState } from './accounts/status-bar-claude-accounts'
import { resolveCodexStatusAccountState } from './accounts/status-bar-codex-accounts'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import type { OwnerUsageRateLimits } from './usage/use-owner-usage-rate-limits'

const EMPTY_CLAUDE = emptyClaudeAccountsState()
const EMPTY_CODEX = emptyCodexAccountsState()

type Props = { ownerUsage: OwnerUsageRateLimits; onManageAccounts: () => void }

export function AgentStatusSegment(props: Props): React.JSX.Element | null {
  const owner = props.ownerUsage.owner
  if (!owner) {
    return null
  }
  const key =
    owner.target.kind === 'environment'
      ? `runtime:${owner.target.environmentId}`
      : `local:${owner.wslHostDistro ?? ''}`
  return <AgentStatusForOwner key={key} {...props} owner={owner} />
}

function AgentStatusForOwner({
  owner,
  ownerUsage,
  onManageAccounts
}: Props & { owner: NonNullable<OwnerUsageRateLimits['owner']> }): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const mode = useAppStoreKey('statusBarUsageMode')
  const { target, wslHostDistro } = owner
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const detectionTarget: AgentDetectionTarget =
    target.kind === 'environment'
      ? { kind: 'runtime', environmentId: target.environmentId }
      : { kind: 'local', worktreeId: FLOATING_TERMINAL_WORKTREE_ID }
  const detected = useDetectedAgents(
    settings && !wslHostDistro ? detectionTarget : undefined,
    'all'
  )
  const readiness = buildAgentReadiness({
    claudeAccounts: resolveClaudeStatusAccountState(
      settings,
      ownerUsage.accounts?.claude ?? EMPTY_CLAUDE,
      environmentId
    ),
    codexAccounts: resolveCodexStatusAccountState(
      settings,
      ownerUsage.accounts?.codex ?? EMPTY_CODEX,
      environmentId
    ),
    rateLimits: ownerUsage.rateLimits,
    detectedAgentIds: detected.detectedIds,
    detectionPending: !wslHostDistro && (detected.isLoading || detected.isRefreshing),
    systemDefaultLabel: t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  })
  const shouldProbe = (provider: 'claude' | 'codex') =>
    Boolean(
      settings &&
      !ownerUsage.remoteUnreachable &&
      readiness.some(
        (row) =>
          row.provider === provider &&
          (wslHostDistro || row.installed === true || row.linkedAccountCount > 0)
      )
    )
  const { probes, check } = useAgentHealth(
    target,
    wslHostDistro,
    shouldProbe('claude'),
    shouldProbe('codex')
  )
  const providers = readiness.filter(
    (row) =>
      shouldShowAgentReadiness(row) &&
      (probes[row.provider]?.snapshot?.cliStatus !== 'unavailable' || row.linkedAccountCount > 0)
  )
  const healthSnapshots = ownerUsage.remoteUnreachable
    ? []
    : providers.flatMap(({ provider }) => {
        const snapshot = probes[provider]?.snapshot
        return snapshot ? [snapshot] : []
      })
  const healthPendingProviders = { claude: probes.claude?.pending, codex: probes.codex?.pending }
  const loadError = Boolean(
    ownerUsage.remoteUnreachable ||
    detected.detectionFailed ||
    probes.claude?.failed ||
    probes.codex?.failed
  )
  const overall = getOverallAgentConnectionState(providers, healthSnapshots, healthPendingProviders)
  if (!settings || providers.length === 0) {
    return null
  }
  const state = loadError && overall === 'ready' ? 'unknown' : overall
  const title = t('auto.components.status.bar.AgentStatusPanel.title', 'Agent status')
  const label = `${title}: ${agentReadinessStateLabel(state, t)}`

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              className="relative"
            >
              <Bot className="size-3.5" />
              <span
                aria-hidden
                className={`absolute bottom-0.5 right-0.5 size-1.5 rounded-full ${agentReadinessDotClass(state)}`}
              />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="end"
        sideOffset={8}
        tone="panel"
        className="w-90 max-w-[calc(100vw-1rem)]"
      >
        <AgentStatusPanel
          providers={providers}
          healthSnapshots={healthSnapshots}
          healthPendingProviders={healthPendingProviders}
          mode={mode}
          ownerLabel={
            ownerUsage.remoteOwner?.label ??
            t('auto.components.status.bar.AgentStatusSegment.thisDevice', 'This device')
          }
          loadError={loadError}
          onModeChange={appStoreActions.setStatusBarUsageMode}
          onCheckAgent={(provider) => void check(provider)}
          onManageAccounts={onManageAccounts}
          updateTarget={wslHostDistro || ownerUsage.remoteUnreachable ? null : detectionTarget}
        />
      </PopoverContent>
    </Popover>
  )
}
