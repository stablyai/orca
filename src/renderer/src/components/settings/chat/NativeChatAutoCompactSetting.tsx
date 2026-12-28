import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  NATIVE_CHAT_AUTO_COMPACT_PERCENT_CHOICES,
  NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES,
  nativeChatAutoCompactPolicy,
  nativeChatAutoCompactSupported,
  updateNativeChatAutoCompactPolicy,
  type NativeChatAutoCompactThresholds
} from '#shared/native-chat/settings/native-chat-auto-compact'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import {
  loadHostStructuredAgents,
  readHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import {
  useRuntimeStatusesViewSelector,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsGroupInsetList } from '../section-layout/SettingsGroup'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

const FALLBACK_COMPACT_AGENTS: readonly string[] = ['antigravity', 'claude', 'codex']
const PRIORITY_ORDER: readonly string[] = [
  'antigravity',
  'claude',
  'codex',
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'copilot'
]

const NONE = 'none'

function formatTokens(tokens: number, intlLocale?: string): string {
  if (tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M`
  }
  if (tokens % 1_000 === 0) {
    return `${tokens / 1_000}k`
  }
  return tokens.toLocaleString(intlLocale)
}

/** The saved value plus the stock choices, so a hand-edited value still shows. */
function choicesWith(stock: readonly number[], current: number | null): number[] {
  return current === null || stock.includes(current)
    ? [...stock]
    : [...stock, current].sort((left, right) => left - right)
}

type LimitSelectProps = {
  value: number | null
  choices: readonly number[]
  disabled: boolean
  ariaLabel: string
  noneLabel: string
  format: (value: number) => string
  onChange: (value: number | null) => void
}

function LimitSelect(props: LimitSelectProps): React.JSX.Element {
  return (
    <Select
      value={props.value === null ? NONE : String(props.value)}
      disabled={props.disabled}
      onValueChange={(next) => props.onChange(next === NONE ? null : Number(next))}
    >
      <SelectTrigger size="sm" className="w-28" aria-label={props.ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{props.noneLabel}</SelectItem>
        {choicesWith(props.choices, props.value).map((choice) => (
          <SelectItem key={choice} value={String(choice)}>
            {props.format(choice)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function orderCompactAgents(
  candidates: readonly string[],
  catalogOrder: ReadonlyMap<string, number>
): string[] {
  const unique = [...new Set(candidates)]
  const priorityIndex = new Map(PRIORITY_ORDER.map((id, index) => [id, index]))
  return unique.sort((left, right) => {
    const leftPriority = priorityIndex.get(left)
    const rightPriority = priorityIndex.get(right)
    if (leftPriority !== undefined || rightPriority !== undefined) {
      return (leftPriority ?? Number.MAX_SAFE_INTEGER) - (rightPriority ?? Number.MAX_SAFE_INTEGER)
    }
    const leftCatalog = catalogOrder.get(left)
    const rightCatalog = catalogOrder.get(right)
    if (leftCatalog !== undefined || rightCatalog !== undefined) {
      return (leftCatalog ?? Number.MAX_SAFE_INTEGER) - (rightCatalog ?? Number.MAX_SAFE_INTEGER)
    }
    return left.localeCompare(right)
  })
}

type PendingHostThresholds = {
  thresholds: NativeChatAutoCompactThresholds
  inFlight: number
}

type NativeChatAutoCompactSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** The host whose chats run automatic threshold compaction. */
  hostScope: SettingsHostScope
  title: string
  description: string
}

export function NativeChatAutoCompactSetting({
  settings,
  updateSettings,
  hostScope,
  title,
  description
}: NativeChatAutoCompactSettingProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostAgentsVersion = useHostStructuredAgentsVersion()
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const executionHostId = environmentId
    ? toRuntimeExecutionHostId(environmentId)
    : LOCAL_EXECUTION_HOST_ID
  const verifiedRemoteStatus = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? lastVerifiedRuntimeStatus(entry) : undefined
  )
  const remoteRuntimeId = verifiedRemoteStatus?.runtimeId ?? null
  const remoteCapabilities = verifiedRemoteStatus?.capabilities

  useEffect(() => {
    if (!hostScope.available) {
      return undefined
    }
    if (environmentId === null) {
      let active = true
      const loadLocal = (capabilities: readonly string[] | null): void => {
        if (active) {
          void loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
        }
      }
      const stopLocal = subscribeLocalRuntimeCapabilitiesKnown(loadLocal)
      void ensureLocalRuntimeCapabilities().then(loadLocal)
      return () => {
        active = false
        stopLocal()
      }
    }
    if (remoteRuntimeId !== null) {
      void loadHostStructuredAgents(executionHostId, remoteCapabilities, remoteRuntimeId)
    }
    return undefined
  }, [environmentId, executionHostId, hostScope.available, remoteCapabilities, remoteRuntimeId])

  const selectCompactAgentIdsKey = useCallback(
    (statuses: Parameters<typeof readHostStructuredAgents>[1]) =>
      recomputeOn([hostAgentsVersion], () => {
        const registered = readHostStructuredAgents(executionHostId, statuses)
        const ids = registered
          ? registered.filter((row) => row.capabilities.compact).map((row) => row.agent)
          : FALLBACK_COMPACT_AGENTS
        return ids.join('\0')
      }),
    [executionHostId, hostAgentsVersion]
  )
  // A joined id string, so status updates re-render only when the agent list changes.
  const compactAgentIdsKey = useRuntimeStatusesViewSelector(selectCompactAgentIdsKey)

  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'nativeChatAutoCompactThresholds',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const [pendingByHost, setPendingByHost] = useState<Map<string, PendingHostThresholds>>(
    () => new Map()
  )
  const pendingByHostRef = useRef<Map<string, PendingHostThresholds>>(new Map())

  const confirmedThresholds = setting.state === 'ready' ? setting.value : null
  const thresholds = pendingByHost.get(executionHostId)?.thresholds ?? confirmedThresholds
  const disabled = confirmedThresholds === null || readOnly || !hostScope.available
  const catalog = getAgentCatalog()
  const catalogLabels = new Map<string, string>(catalog.map((agent) => [agent.id, agent.label]))
  const catalogOrder = new Map<string, number>(catalog.map((agent, index) => [agent.id, index]))

  const registeredIds = compactAgentIdsKey ? compactAgentIdsKey.split('\0') : []
  const configuredIds = thresholds ? Object.keys(thresholds) : []
  const agents = orderCompactAgents(
    [...registeredIds, ...configuredIds].filter(nativeChatAutoCompactSupported),
    catalogOrder
  )

  return (
    <div data-settings-row="" className="space-y-3 py-3">
      <div className="space-y-0.5">
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">
          {setting.state === 'unsupported' || readOnly
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description}
        </div>
      </div>
      <div
        aria-hidden
        className="flex justify-end gap-2 px-3 text-xs font-medium text-muted-foreground"
      >
        <span className="w-28 px-3">
          {t('components.settings.nativeChat.autoCompactPercentColumn', 'Window %')}
        </span>
        <span className="w-28 px-3">
          {t('components.settings.nativeChat.autoCompactCapColumn', 'Token cap')}
        </span>
      </div>
      <SettingsGroupInsetList rowCount={agents.length} label={title}>
        {agents.map((agentId) => {
          const label = catalogLabels.get(agentId) ?? agentId
          const policy =
            thresholds === null
              ? null
              : nativeChatAutoCompactPolicy(
                  { nativeChatAutoCompactThresholds: thresholds },
                  agentId
                )
          const percent = policy?.percent ?? null
          const maxTokens = policy?.maxTokens ?? null
          const save = (next: { percent: number | null; maxTokens: number | null }) => {
            if (confirmedThresholds === null || readOnly || !hostScope.available) {
              return
            }
            const targetHostId = executionHostId
            const currentPending = pendingByHostRef.current.get(targetHostId)
            const base = currentPending?.thresholds ?? confirmedThresholds
            const nextThresholds = updateNativeChatAutoCompactPolicy(base, agentId, next)
            const nextMap = new Map(pendingByHostRef.current)
            nextMap.set(targetHostId, {
              thresholds: nextThresholds,
              inFlight: (currentPending?.inFlight ?? 0) + 1
            })
            pendingByHostRef.current = nextMap
            setPendingByHost(nextMap)
            void update(nextThresholds).finally(() => {
              const active = pendingByHostRef.current.get(targetHostId)
              if (!active) {
                return
              }
              const nextSettled = new Map(pendingByHostRef.current)
              const remaining = active.inFlight - 1
              if (remaining > 0) {
                nextSettled.set(targetHostId, { ...active, inFlight: remaining })
              } else {
                nextSettled.delete(targetHostId)
              }
              pendingByHostRef.current = nextSettled
              setPendingByHost(nextSettled)
            })
          }
          const rowDisabled = disabled || thresholds === null
          return (
            <div key={agentId} className="flex items-center justify-between gap-4 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {isTuiAgent(agentId) ? <AgentIcon agent={agentId} size={16} /> : null}
                <span className="truncate text-sm font-medium">{label}</span>
                {thresholds !== null && policy === null ? (
                  <span className="text-xs text-muted-foreground">
                    {t('components.settings.nativeChat.autoCompactOff', 'Off')}
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <LimitSelect
                  value={percent}
                  choices={NATIVE_CHAT_AUTO_COMPACT_PERCENT_CHOICES}
                  disabled={rowDisabled}
                  ariaLabel={t(
                    'components.settings.nativeChat.autoCompactPercentAriaLabel',
                    'Auto-compact share of the context window for {{agent}}',
                    { agent: label }
                  )}
                  noneLabel={t('components.settings.nativeChat.autoCompactNoPercent', 'No %')}
                  format={(value) => `${value}%`}
                  onChange={(value) => save({ percent: value, maxTokens })}
                />
                <LimitSelect
                  value={maxTokens}
                  choices={NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES}
                  disabled={rowDisabled}
                  ariaLabel={t(
                    'components.settings.nativeChat.autoCompactCapAriaLabel',
                    'Auto-compact token cap for {{agent}}',
                    { agent: label }
                  )}
                  noneLabel={t('components.settings.nativeChat.autoCompactNoCap', 'No cap')}
                  format={(value) => formatTokens(value, intlLocale)}
                  onChange={(value) => save({ percent, maxTokens: value })}
                />
              </div>
            </div>
          )
        })}
      </SettingsGroupInsetList>
    </div>
  )
}
