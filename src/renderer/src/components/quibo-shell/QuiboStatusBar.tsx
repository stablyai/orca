import type React from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { HealthPlaceholder } from './HealthPlaceholder'
import { computerEngineLabel, computerEngineState } from './quibo-computer-connection'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboClaudeLimits, QuiboComputerOption, QuiboSectionId } from './quibo-shell-types'

type QuiboStatusBarProps = {
  activeComputer: QuiboComputerOption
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
  activeComputer,
  health,
  notionConnected,
  healthChecking,
  claudeLimits,
  runningAgentsCount,
  waitingAgentsCount,
  onNavigate,
  onOpenAccounts,
  onRefresh
}: QuiboStatusBarProps): React.JSX.Element {
  const t = useTranslate()
  const strong = <strong className="font-medium text-[#a1a1aa]" />
  const hostName = formatComputerName(health?.hostname || activeComputer.label)
  const hostAddr = health?.address || activeComputer.address
  const hostText = hostAddr && hostAddr !== hostName ? `${hostName} · ${hostAddr}` : hostName
  const btnCls =
    'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]'
  return (
    <footer
      data-quibo-status-bar=""
      className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#232327] bg-[#101012] px-2 font-mono text-[11px] text-[#6e6e77] select-none"
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            onNavigate('home')
            onRefresh()
          }}
          title={t('quibo.shell.statusBar.openHealth', 'Open machine health & refresh')}
          className={btnCls}
        >
          <span>
            {health ? (
              <Trans
                i18n={i18n}
                defaults={t(
                  'quibo.shell.statusBar.cpuUsed',
                  'Used <strong>{{percent}}%</strong> CPU'
                )}
                values={{ percent: health.cpuPercent }}
                components={{ strong }}
              />
            ) : (
              <Trans
                i18n={i18n}
                defaults={t('quibo.shell.statusBar.cpuPending', 'CPU <pending></pending>')}
                components={{ pending: <HealthPlaceholder checking={healthChecking} /> }}
              />
            )}
          </span>
        </button>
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
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('home')}
          title={t('quibo.shell.statusBar.viewHost', 'View host overview')}
          className={btnCls}
        >
          {hostText}
        </button>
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
                computerEngineState(activeComputer.connection, false, healthChecking),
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
