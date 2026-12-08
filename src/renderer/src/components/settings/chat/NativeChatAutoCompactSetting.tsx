import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  NATIVE_CHAT_AUTO_COMPACT_OFF,
  NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES,
  nativeChatAutoCompactThresholdTokens,
  updateNativeChatAutoCompactThreshold,
  type NativeChatAutoCompactThresholds
} from '../../../../../shared/native-chat/settings/native-chat-auto-compact'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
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
  useAppStoreWithHostStatuses,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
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
  'copilot',
  'grok'
]

function formatAutoCompactThreshold(
  tokens: number,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (tokens <= NATIVE_CHAT_AUTO_COMPACT_OFF) {
    return t('components.settings.nativeChat.autoCompactOff', 'Off')
  }
  if (tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M`
  }
  if (tokens % 1_000 === 0) {
    return `${tokens / 1_000}k`
  }
  return tokens.toLocaleString(intlLocale)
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
  const headingId = useId()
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

  const compactAgentIdsKey = useAppStoreWithHostStatuses((_appState, statuses) =>
    recomputeOn([hostAgentsVersion], () => {
      const registered = readHostStructuredAgents(executionHostId, statuses)
      const ids = registered
        ? registered.filter((row) => row.capabilities.compact).map((row) => row.agent)
        : FALLBACK_COMPACT_AGENTS
      return ids.join('\0')
    })
  )

  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'nativeChatAutoCompactThresholds',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const [pending, setPending] = useState<{
    hostId: string
    thresholds: NativeChatAutoCompactThresholds
    inFlight: number
  } | null>(null)
  const pendingRef = useRef<{
    hostId: string
    thresholds: NativeChatAutoCompactThresholds
    inFlight: number
  } | null>(null)

  const confirmedThresholds = setting.state === 'ready' ? setting.value : null
  const thresholds = pending?.hostId === executionHostId ? pending.thresholds : confirmedThresholds
  const disabled = confirmedThresholds === null || readOnly || !hostScope.available
  const catalog = getAgentCatalog()
  const catalogLabels = new Map<string, string>(catalog.map((agent) => [agent.id, agent.label]))
  const catalogOrder = new Map<string, number>(catalog.map((agent, index) => [agent.id, index]))

  const registeredIds = compactAgentIdsKey ? compactAgentIdsKey.split('\0') : []
  const configuredIds = thresholds ? Object.keys(thresholds) : []
  const agents = orderCompactAgents([...registeredIds, ...configuredIds], catalogOrder)

  return (
    <div data-settings-row="" className="space-y-3 py-3">
      <div className="space-y-0.5">
        <div id={headingId} className="text-sm font-medium">
          {title}
        </div>
        <div className="text-xs text-muted-foreground">
          {setting.state === 'unsupported' || readOnly
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description}
        </div>
      </div>
      <div
        role="region"
        aria-labelledby={headingId}
        className="scrollbar-sleek max-h-64 overflow-y-auto rounded-md border border-border/60 bg-background/40 px-3 divide-y divide-border/50"
      >
        {agents.map((agentId) => {
          const label = catalogLabels.get(agentId) ?? agentId
          const current =
            thresholds === null
              ? null
              : (nativeChatAutoCompactThresholdTokens(
                  { nativeChatAutoCompactThresholds: thresholds },
                  agentId
                ) ?? NATIVE_CHAT_AUTO_COMPACT_OFF)
          const options =
            current === null || NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES.includes(current)
              ? NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES
              : [
                  NATIVE_CHAT_AUTO_COMPACT_OFF,
                  current,
                  ...NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES.filter(
                    (choice) => choice !== NATIVE_CHAT_AUTO_COMPACT_OFF
                  )
                ]
          return (
            <div key={agentId} className="flex items-center justify-between gap-4 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {isTuiAgent(agentId) ? <AgentIcon agent={agentId} size={16} /> : null}
                <span className="truncate text-sm font-medium">{label}</span>
              </div>
              <Select
                value={current === null ? '' : String(current)}
                disabled={disabled}
                onValueChange={(value) => {
                  if (confirmedThresholds === null || readOnly || !hostScope.available) {
                    return
                  }
                  const targetHostId = executionHostId
                  const currentPending =
                    pendingRef.current?.hostId === targetHostId ? pendingRef.current : null
                  const base = currentPending?.thresholds ?? confirmedThresholds
                  const next = updateNativeChatAutoCompactThreshold(base, agentId, Number(value))
                  const nextPending = {
                    hostId: targetHostId,
                    thresholds: next,
                    inFlight: (currentPending?.inFlight ?? 0) + 1
                  }
                  pendingRef.current = nextPending
                  setPending(nextPending)
                  void update(next).finally(() => {
                    const active = pendingRef.current
                    if (!active || active.hostId !== targetHostId) {
                      return
                    }
                    const remaining = active.inFlight - 1
                    const settled = remaining > 0 ? { ...active, inFlight: remaining } : null
                    pendingRef.current = settled
                    setPending(settled)
                  })
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="min-w-28"
                  aria-label={t(
                    'components.settings.nativeChat.autoCompactAgentAriaLabel',
                    'Auto-compact threshold for {{agent}}',
                    { agent: label }
                  )}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((choice) => (
                    <SelectItem key={choice} value={String(choice)}>
                      {formatAutoCompactThreshold(choice, t, intlLocale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )
        })}
      </div>
    </div>
  )
}
