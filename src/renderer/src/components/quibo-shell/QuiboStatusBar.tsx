import type React from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { computerEngineLabel, computerEngineState } from './quibo-computer-connection'
import { QuiboResourceControls, type QuiboResourceProps } from './QuiboResourcePopover'
import type { QuiboClaudeLimits, QuiboSectionId } from './quibo-shell-types'

type QuiboStatusBarProps = QuiboResourceProps & {
  health: QuiboMachineHealth | null
  /** Of the selected organisation; an older computer reports one state for all of them. */
  notionConnected?: boolean
  healthChecking: boolean
  claudeLimits: QuiboClaudeLimits
  runningAgentsCount: number
  waitingAgentsCount: number
  onNavigate: (section: QuiboSectionId) => void
  onOpenAccounts: () => void
  onRefresh: () => void
}

export function QuiboStatusBar({
  health,
  notionConnected,
  healthChecking,
  claudeLimits,
  runningAgentsCount,
  waitingAgentsCount,
  onNavigate,
  onOpenAccounts,
  onRefresh,
  ...resources
}: QuiboStatusBarProps): React.JSX.Element {
  const t = useTranslate()
  const strong = <strong className="font-medium text-[#a1a1aa]" />
  const btnCls =
    'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]'
  return (
    <footer
      data-quibo-status-bar=""
      className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#232327] bg-[#101012] px-2 font-mono text-[11px] text-[#6e6e77] select-none"
    >
      <div className="flex items-center gap-1.5">
        <QuiboResourceControls {...resources} />
        {claudeLimits.fiveHourPercent !== null ? (
          <button
            type="button"
            onClick={onOpenAccounts}
            title={t('quibo.shell.statusBar.openAccounts', 'Open AI Provider Accounts')}
            className={btnCls}
          >
            <span className="size-1.5 rounded-full bg-[#34d399]" />
            <span>
              <Trans
                i18n={i18n}
                defaults={
                  claudeLimits.weeklyPercent === null
                    ? t('quibo.shell.statusBar.claudeFiveHour', '<strong>{{fiveHour}}%</strong> 5h')
                    : t(
                        'quibo.shell.statusBar.claudeFiveHourAndWeek',
                        '<strong>{{fiveHour}}%</strong> 5h · {{week}}% 7d'
                      )
                }
                values={{
                  fiveHour: claudeLimits.fiveHourPercent,
                  week: claudeLimits.weeklyPercent
                }}
                components={{ strong }}
              />
            </span>
          </button>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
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
                computerEngineState(resources.activeComputer.connection, false, healthChecking),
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
            ? t('quibo.shell.statusBar.notionSynced', 'Notion synced')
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
          {t('quibo.shell.statusBar.agents', '{{count}} agents', {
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
