import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { computerEngineLabel, computerEngineState } from './quibo-computer-connection'
import { QuiboClaudeLimitsButton } from './QuiboClaudeLimitsButton'
import { QuiboComputerSwitcher, type QuiboComputerSwitcherProps } from './QuiboComputerSwitcher'
import { QuiboResourceIndicator } from './QuiboResourcePopover'
import type { QuiboClaudeLimits, QuiboSectionId } from './quibo-shell-types'

type QuiboStatusBarProps = QuiboComputerSwitcherProps & {
  health: QuiboMachineHealth | null
  /** Of the selected organisation; an older computer reports one state for all of them. */
  notionConnected?: boolean
  notionSynced: boolean
  healthChecking: boolean
  claudeLimits: QuiboClaudeLimits
  /** Whose account the limits are of. */
  claudeComputerName: string
  /** Null when the organisation's agents could not be read. */
  runningAgentsCount: number | null
  waitingAgentsCount: number
  onNavigate: (section: QuiboSectionId) => void
  onOpenAccounts: () => void
  onRefresh: () => void
}

export function QuiboStatusBar({
  health,
  notionConnected,
  notionSynced,
  healthChecking,
  claudeLimits,
  claudeComputerName,
  runningAgentsCount,
  waitingAgentsCount,
  onNavigate,
  onOpenAccounts,
  onRefresh,
  ...switcher
}: QuiboStatusBarProps): React.JSX.Element {
  const t = useTranslate()
  const btnCls =
    'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]'
  return (
    <footer
      data-quibo-status-bar=""
      className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#232327] bg-[#101012] px-2 font-mono text-[11px] text-[#6e6e77] select-none"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <QuiboResourceIndicator activeComputer={switcher.activeComputer} fleet={switcher.fleet} />
        <QuiboComputerSwitcher {...switcher} />
        <QuiboClaudeLimitsButton
          limits={claudeLimits}
          computerName={claudeComputerName}
          className={`${btnCls} min-w-0`}
          onOpenAccounts={onOpenAccounts}
        />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            onNavigate('home')
            onRefresh()
          }}
          title={t('quibo.shell.statusBar.refreshEngine', 'Refresh engine status')}
          className={btnCls}
        >
          <span
            className={`size-1.5 rounded-full ${health?.engineOnline ? 'bg-[#34d399]' : 'bg-[#6e6e77]'}`}
          />
          {health?.engineOnline
            ? t('quibo.shell.engine.label', 'Engine')
            : computerEngineLabel(
                computerEngineState(switcher.activeComputer.connection, false, healthChecking),
                t
              )}
        </button>
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('tasks')}
          title={t('quibo.shell.statusBar.openTasks', 'Open Tasks board')}
          className={btnCls}
        >
          {(notionConnected ?? health?.notionConnected)
            ? notionSynced
              ? t('quibo.shell.statusBar.notionSynced', 'Notion synced')
              : t('quibo.shell.statusBar.notionConnected', 'Notion connected')
            : healthChecking
              ? t('quibo.shell.statusBar.notionChecking', 'Checking Notion…')
              : t('quibo.shell.statusBar.notionOff', 'Notion off')}
        </button>
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('agents')}
          title={t('quibo.shell.statusBar.openAgents', 'Open Agents terminal')}
          className={btnCls}
        >
          {runningAgentsCount === null
            ? t('quibo.shell.statusBar.agentsUnknown', 'Agents unknown')
            : t('quibo.shell.statusBar.agents', '{{count}} agents', {
                count: runningAgentsCount,
                defaultValue_one: '{{count}} agent'
              })}
          {waitingAgentsCount > 0 ? (
            <span className="text-status-warning-text">
              {'· '}
              {t('quibo.shell.agents.waitingCount', '{{count}} waiting', {
                count: waitingAgentsCount
              })}
            </span>
          ) : null}
        </button>
      </div>
    </footer>
  )
}
