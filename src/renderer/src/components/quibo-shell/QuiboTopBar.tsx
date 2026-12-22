import type React from 'react'
import { Check, ChevronDown, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { computerDotClass } from './quibo-computer-connection'
import type { QuiboComputerOption } from './quibo-shell-types'

type QuiboTopBarProps = {
  computers: readonly QuiboComputerOption[]
  activeComputer: QuiboComputerOption
  onSelectComputer: (id: string) => void
  onOpenSettings: () => void
  onOpenSearch: () => void
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  health: QuiboMachineHealth | null
}

export function formatComputerName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.local$/i, '')
    .replace(/^[A-Za-z]+(?:'s\s+|s-)(?=Mac\b)/i, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || raw
}

export function QuiboTopBar({
  computers,
  activeComputer,
  onSelectComputer,
  onOpenSettings,
  onOpenSearch,
  sidebarCollapsed,
  onToggleSidebar,
  health
}: QuiboTopBarProps): React.JSX.Element {
  const t = useTranslate()
  const modifier = getShortcutPlatform() === 'darwin' ? '⌘' : 'Ctrl+'
  const displayLabel = activeComputer.isAllMachines
    ? activeComputer.label
    : formatComputerName(health?.hostname || activeComputer.label)
  const secondaryLabel = activeComputer.isAllMachines
    ? activeComputer.subtitle
    : !activeComputer.isLocal
      ? [activeComputer.address, activeComputer.subtitle].filter(Boolean).join(' · ')
      : activeComputer.subtitle
  return (
    <header
      data-quibo-topbar=""
      className="flex h-10 shrink-0 items-center border-b border-[#232327] bg-[#101012] pl-[78px] pr-3.5 text-[#ececef] select-none"
    >
      <span className="text-[13px] font-semibold tracking-[-0.01em] text-[#ececef]">
        {t('quibo.shell.topBar.brand', 'Quibo')}
      </span>
      <div className="titlebar-no-drag ml-2.5 flex items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={
            sidebarCollapsed
              ? t('quibo.shell.topBar.showSidebarShortcut', 'Show sidebar ({{shortcut}})', {
                  shortcut: `${modifier}B`
                })
              : t('quibo.shell.topBar.hideSidebarShortcut', 'Hide sidebar ({{shortcut}})', {
                  shortcut: `${modifier}B`
                })
          }
          aria-label={
            sidebarCollapsed
              ? t('quibo.shell.topBar.showSidebar', 'Show sidebar')
              : t('quibo.shell.topBar.hideSidebar', 'Hide sidebar')
          }
          className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-md text-[#6e6e77] transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="size-3.5" />
          ) : (
            <PanelLeftClose className="size-3.5" />
          )}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="quibo-computer-switcher"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#232327] bg-[#1c1c20] px-2.5 py-1 text-[12px] text-[#ececef] transition-colors hover:border-[#2f2f36] hover:bg-[#222226]"
            >
              <span
                className={`size-[7px] shrink-0 rounded-full ${computerDotClass(activeComputer.connection)}`}
              />
              <span className="font-medium">{displayLabel}</span>
              <ChevronDown className="size-3 text-[#6e6e77]" />
              <span className="ml-0.5 text-[11px] text-[#6e6e77]">· {secondaryLabel}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-64">
            <DropdownMenuLabel>{t('quibo.shell.topBar.computers', 'Computers')}</DropdownMenuLabel>
            {computers.map((computer) => (
              <DropdownMenuItem key={computer.id} onSelect={() => onSelectComputer(computer.id)}>
                <span
                  className={`mr-2 size-2 rounded-full ${computerDotClass(computer.connection)}`}
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[12.5px] font-medium">{computer.label}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {computer.subtitle}
                  </span>
                </div>
                {computer.id === activeComputer.id ? <Check className="size-3.5" /> : null}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onOpenSettings}>
              {t('quibo.shell.topBar.manageServers', 'Manage remote servers…')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Real flex child: empty justify-between gaps are unreliable Electron drag hit targets. */}
      <div
        data-quibo-topbar-drag=""
        className="min-h-full min-w-2 flex-1 self-stretch"
        aria-hidden
      />

      <div className="titlebar-no-drag flex items-center gap-3">
        <button
          type="button"
          data-testid="quibo-topbar-search"
          onClick={onOpenSearch}
          className="flex w-44 items-center gap-2 rounded-md border border-[#232327] bg-[#141417] px-2.5 py-1 text-[12px] text-[#6e6e77] transition-colors hover:border-[#2f2f36] hover:text-[#a1a1aa]"
        >
          <Search className="size-3 shrink-0" />
          <span className="flex-1 text-left">{t('quibo.shell.topBar.jumpTo', 'Jump to…')}</span>
          <span className="rounded border border-[#232327] bg-[#1c1c20] px-1 py-0.5 font-mono text-[10px] text-[#6e6e77]">
            {`${modifier}K`}
          </span>
        </button>
        {health ? (
          <span className="font-mono text-[11.5px] text-[#a1a1aa]">
            {t('quibo.shell.topBar.health', 'CPU {{cpu}}% · {{free}} GB free', {
              cpu: health.cpuPercent,
              free: health.memoryFreeGb.toFixed(1)
            })}
          </span>
        ) : null}
      </div>
    </header>
  )
}
