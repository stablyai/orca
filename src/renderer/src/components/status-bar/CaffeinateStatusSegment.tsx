import { useEffect, useState } from 'react'
import { Coffee } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAgentAwakeModeLabel,
  getAgentAwakeTitle
} from '../settings/agents/behavior/agent-awake-copy'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode,
  type ComputerAwakeReason,
  type ComputerAwakeStatus
} from '#shared/app-lifecycle/computer-awake-mode'
import { formatCaffeinateStatusText, formatCaffeinateTooltip } from './caffeinate-status-display'
import { KeepScreenOnMenuItem } from './KeepScreenOnMenuItem'
import { TerminalProcessAwakeMenuItem } from './TerminalProcessAwakeMenuItem'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { appStoreActions } from '@/store/actions'

const EMPTY_REASONS: readonly ComputerAwakeReason[] = []
const MANUAL_REASONS: readonly ComputerAwakeReason[] = ['manual']

const INACTIVE_STATUS: ComputerAwakeStatus = {
  mode: 'off',
  active: false,
  reasons: EMPTY_REASONS
}

export function CaffeinateStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
  const configuredMode = useAppStoreKey('settings', (settings) =>
    normalizeComputerAwakeMode(
      settings?.computerAwakeMode,
      settings?.keepComputerAwakeWhileAgentsRun
    )
  )
  const keepAwakeForTerminals = useAppStoreKey(
    'settings',
    (settings) => settings?.keepComputerAwakeWhileTerminalProcessesRun === true
  )
  const updateSettings = appStoreActions.updateSettings
  const [serviceStatus, setServiceStatus] = useState<ComputerAwakeStatus>(INACTIVE_STATUS)

  useEffect(() => {
    let mounted = true
    const unsubscribe = window.api.agentAwake.onChanged((status) => {
      if (mounted) {
        setServiceStatus(status)
      }
    })
    void window.api.agentAwake
      .getStatus()
      .then((status) => {
        if (mounted) {
          setServiceStatus(status)
        }
      })
      .catch(() => {})
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  if (isPairedWebClientWindow() || blocked) {
    return null
  }

  const mode = serviceStatus.mode === configuredMode ? serviceStatus.mode : configuredMode
  const active =
    serviceStatus.mode === configuredMode ? serviceStatus.active : configuredMode === 'on'
  const reasons =
    serviceStatus.mode === configuredMode
      ? (serviceStatus.reasons ?? EMPTY_REASONS)
      : configuredMode === 'on'
        ? MANUAL_REASONS
        : EMPTY_REASONS
  const title = getAgentAwakeTitle(t)
  const statusText = formatCaffeinateStatusText(mode, active, keepAwakeForTerminals, t)
  const ariaLabel = t(
    'auto.components.status.bar.CaffeinateStatusSegment.ariaLabel',
    '{{title}}, {{status}}',
    { title, status: statusText }
  )

  const setMode = (nextMode: string): void => {
    void updateSettings(computerAwakeSettingsForMode(normalizeComputerAwakeMode(nextMode)))
  }

  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex cursor-pointer items-center rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
              aria-label={ariaLabel}
            >
              {/* Icon only: the mode and whether it is keeping awake are in the tooltip and menu. */}
              <Coffee className={`size-3 ${active ? 'text-foreground' : ''}`} />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {formatCaffeinateTooltip(mode, active, reasons, keepAwakeForTerminals, t)}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="end"
        sideOffset={8}
        className="w-64"
      >
        <DropdownMenuLabel className="flex items-center justify-between gap-3">
          <span>{title}</span>
          <span className="font-normal text-muted-foreground">{statusText}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={mode} onValueChange={setMode}>
          <DropdownMenuRadioItem value="on" className="py-1.5">
            <span className="flex flex-col">
              <span>{getAgentAwakeModeLabel('on', t)}</span>
              <span className="text-[11px] font-normal text-muted-foreground">
                {t(
                  'auto.components.status.bar.CaffeinateStatusSegment.onDescription',
                  'Keep this computer awake continuously'
                )}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="auto" className="py-1.5">
            <span className="flex flex-col">
              <span>{getAgentAwakeModeLabel('auto', t)}</span>
              <span className="text-[11px] font-normal text-muted-foreground">
                {t(
                  'auto.components.status.bar.CaffeinateStatusSegment.autoDescription',
                  'Stay awake while an agent is working'
                )}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="off" className="py-1.5">
            <span className="flex flex-col">
              <span>{getAgentAwakeModeLabel('off', t)}</span>
              <span className="text-[11px] font-normal text-muted-foreground">
                {keepAwakeForTerminals
                  ? t(
                      'auto.components.status.bar.CaffeinateStatusSegment.offDescriptionWithTerminals',
                      'Allow normal system sleep when terminals are idle'
                    )
                  : t(
                      'auto.components.status.bar.CaffeinateStatusSegment.offDescription',
                      'Allow normal system sleep behavior'
                    )}
              </span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <TerminalProcessAwakeMenuItem />
        <KeepScreenOnMenuItem awakeOff={mode === 'off' && !keepAwakeForTerminals} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
