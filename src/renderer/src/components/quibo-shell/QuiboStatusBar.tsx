import type React from 'react'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboClaudeLimits, QuiboComputerOption, QuiboSectionId } from './quibo-shell-types'

type QuiboStatusBarProps = {
  activeComputer: QuiboComputerOption
  health: QuiboMachineHealth | null
  claudeLimits: QuiboClaudeLimits
  runningAgentsCount: number
  onNavigate: (section: QuiboSectionId) => void
  onOpenAccounts: () => void
  onRefresh: () => void
}

export function QuiboStatusBar({
  activeComputer,
  health,
  claudeLimits,
  runningAgentsCount,
  onNavigate,
  onOpenAccounts,
  onRefresh
}: QuiboStatusBarProps): React.JSX.Element {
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
          title="Open machine health & refresh"
          className={btnCls}
        >
          <span>
            Used <strong className="font-medium text-[#a1a1aa]">{health?.cpuPercent ?? 0}%</strong>{' '}
            CPU
          </span>
        </button>
        {claudeLimits.fiveHourPercent !== null ? (
          <button
            type="button"
            onClick={onOpenAccounts}
            title="Open AI Provider Accounts"
            className={btnCls}
          >
            <span className="size-1.5 rounded-full bg-[#34d399]" />
            <strong className="font-medium text-[#a1a1aa]">
              {claudeLimits.fiveHourPercent}%
            </strong>{' '}
            5h
            {claudeLimits.weeklyPercent !== null ? ` · ${claudeLimits.weeklyPercent}% 7d` : ''}
          </button>
        ) : null}
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('home')}
          title="View host overview"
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
          title="Refresh engine status"
          className={btnCls}
        >
          <span
            className={`size-1.5 rounded-full ${health?.engineOnline ? 'bg-[#34d399]' : 'bg-[#6e6e77]'}`}
          />
          {health?.engineOnline ? 'Engine' : 'Engine offline'}
        </button>
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('tasks')}
          title="Open Tasks board"
          className={btnCls}
        >
          {health?.notionConnected ? 'Notion synced' : 'Notion off'}
        </button>
        <span className="text-[#232327]">|</span>
        <button
          type="button"
          onClick={() => onNavigate('agents')}
          title="Open Agents terminal"
          className={btnCls}
        >
          {runningAgentsCount} agents
        </button>
      </div>
    </footer>
  )
}
