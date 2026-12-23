import type React from 'react'
import { PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type QuiboTopBarProps = {
  onOpenSearch: () => void
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  bell: React.ReactNode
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
  onOpenSearch,
  sidebarCollapsed,
  onToggleSidebar,
  bell
}: QuiboTopBarProps): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const searchShortcut = formatOptionalPrimaryShortcutLabel('worktree.palette', keybindings)
  const sidebarShortcut = formatOptionalPrimaryShortcutLabel('sidebar.left.toggle', keybindings)
  const sidebarLabel = sidebarCollapsed
    ? t('quibo.shell.topBar.showSidebar', 'Show sidebar')
    : t('quibo.shell.topBar.hideSidebar', 'Hide sidebar')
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
          title={sidebarShortcut ? `${sidebarLabel} (${sidebarShortcut})` : sidebarLabel}
          aria-label={sidebarLabel}
          className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-md text-[#6e6e77] transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="size-3.5" />
          ) : (
            <PanelLeftClose className="size-3.5" />
          )}
        </button>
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
          <span className="min-w-0 flex-1 truncate text-left">
            {t('quibo.shell.topBar.jumpTo', 'Jump to…')}
          </span>
          {searchShortcut ? (
            <span className="shrink-0 rounded border border-[#232327] bg-[#1c1c20] px-1 py-0.5 font-mono text-[10px] text-[#6e6e77]">
              {searchShortcut}
            </span>
          ) : null}
        </button>
        {bell}
      </div>
    </header>
  )
}
