import { Activity, Blocks, GitCommitHorizontal, Plug, Server } from 'lucide-react'
import React from 'react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { togglePluginsSettings } from '@/components/settings/navigation/open-plugins-settings'
import { shouldShowPluginsStatusSegment } from '@/components/app-rail/plugins-rail-page-visibility'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import type { StatusBarController } from './use-status-bar-controller'

export type StatusBarUsageAgentId = ProviderRateLimits['provider']

export type StatusBarUsageAgentItem = {
  id: StatusBarUsageAgentId
  icon: React.ReactNode
  menuLabel: string
  agentLabel: string
  checked: boolean
}

export function getAvailableStatusBarUsageItems({
  detectedAgentIds,
  rateLimits,
  statusBarItems,
  t
}: {
  detectedAgentIds: StatusBarController['detectedAgentIds']
  rateLimits: RateLimitState
  statusBarItems: readonly StatusBarItem[]
  t: Translate
}): StatusBarUsageAgentItem[] {
  const items: StatusBarUsageAgentItem[] = []
  const push = (id: StatusBarUsageAgentId, icon: React.ReactNode, menuLabel: string): void => {
    items.push({
      id,
      icon,
      menuLabel,
      agentLabel: getProviderDisplayName(id),
      checked: statusBarItems.includes(id)
    })
  }
  if (isStatusBarItemAvailable('claude', detectedAgentIds)) {
    push(
      'claude',
      <ClaudeIcon size={14} />,
      t('auto.components.status.bar.StatusBar.3885eb74d8', 'Claude Usage')
    )
  }
  if (isStatusBarItemAvailable('codex', detectedAgentIds)) {
    push(
      'codex',
      <OpenAIIcon size={14} />,
      t('auto.components.status.bar.StatusBar.c0909c686e', 'Codex Usage')
    )
  }
  if (isStatusBarItemAvailable('gemini', detectedAgentIds)) {
    push(
      'gemini',
      <AgentIcon agent="gemini" size={14} />,
      t('auto.components.status.bar.StatusBar.c1df0d67ec', 'Gemini Usage')
    )
  }
  if (
    isAntigravityStatusBarItemAvailable(
      detectedAgentIds,
      rateLimits.antigravity,
      rateLimits.antigravityTarget,
      (rateLimits.antigravityAccounts?.length ?? 0) > 0
    )
  ) {
    push(
      'antigravity',
      <AgentIcon agent="antigravity" size={14} />,
      t('auto.components.status.bar.StatusBar.antigravityUsageMenu', 'Antigravity Usage')
    )
  }
  push(
    'opencode-go',
    <OpenCodeGoIcon size={14} />,
    t('auto.components.status.bar.StatusBar.8c86cd77b0', 'OpenCode Go Usage')
  )
  if (isStatusBarItemAvailable('kimi', detectedAgentIds)) {
    push(
      'kimi',
      <AgentIcon agent="kimi" size={14} />,
      t('auto.components.status.bar.StatusBar.5e59007df4', 'Kimi Usage')
    )
  }
  push(
    'minimax',
    <MiniMaxIcon size={14} />,
    t('auto.components.status.bar.StatusBar.3bbf140864', 'MiniMax Usage')
  )
  if (isStatusBarItemAvailable('grok', detectedAgentIds)) {
    push(
      'grok',
      <AgentIcon agent="grok" size={14} />,
      t('auto.components.status.bar.StatusBar.grokUsageMenu', 'Grok Usage')
    )
  }
  if (isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)) {
    push(
      'zcode',
      <AgentIcon agent="zcode" size={14} />,
      t('auto.components.status.bar.StatusBar.zcodeUsageMenu', 'ZCode Usage')
    )
  }
  if (isStatusBarItemAvailable('muse', detectedAgentIds)) {
    push(
      'muse',
      <AgentIcon agent="muse" size={14} />,
      t('auto.components.status.bar.StatusBar.museUsageMenu', 'Muse Usage')
    )
  }
  push(
    'cursor',
    <AgentIcon agent="cursor" size={14} />,
    t('auto.components.status.bar.StatusBar.cursorUsageMenu', 'Cursor Usage')
  )
  push(
    'copilot',
    <AgentIcon agent="copilot" size={14} />,
    t('auto.components.status.bar.StatusBar.copilotUsageMenu', 'Copilot Usage')
  )
  push(
    'deepseek',
    <AgentIcon agent="dsh" size={14} />,
    t('auto.components.status.bar.StatusBar.deepseekUsageMenu', 'DeepSeek Balance')
  )
  return items
}

export function StatusBarVisibilityMenu({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const {
    detectedAgentIds,
    menuOpen,
    menuPoint,
    ownerUsage,
    recordFeatureInteraction,
    setMenuOpen,
    statusBarItems,
    toggleStatusBarItem
  } = controller
  const usageItems = getAvailableStatusBarUsageItems({
    detectedAgentIds,
    rateLimits: ownerUsage.rateLimits,
    statusBarItems,
    t
  })
  // Plugins moved here from its status bar icon; with the app rail on it lives on the rail instead.
  const showPlugins =
    useAppStore((s) => shouldShowPluginsStatusSegment(s.settings)) && !isPairedWebClientWindow()
  const pluginsShortcut = useShortcutKeyComboDetails('view.plugins')

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none absolute size-px opacity-0"
          style={{ left: menuPoint.x, top: menuPoint.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-0 w-fit" sideOffset={0} align="start">
        {usageItems.map((item) => (
          <DropdownMenuCheckboxItem
            key={item.id}
            checked={item.checked}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem(item.id)
            }}
          >
            {item.icon}
            {item.menuLabel}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('ssh')}
          onCheckedChange={() => {
            recordFeatureInteraction('ssh')
            toggleStatusBarItem('ssh')
          }}
        >
          <Server className="size-3.5" />
          {t('auto.components.status.bar.StatusBar.24ac89df1a', 'Remote Hosts')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('resource-usage')}
          onCheckedChange={() => {
            recordFeatureInteraction('resource-manager')
            toggleStatusBarItem('resource-usage')
          }}
        >
          <Activity className="size-3.5" />
          {t('auto.components.status.bar.StatusBar.d1e1a7a6bf', 'Resource Manager')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('ports')}
          onCheckedChange={() => {
            recordFeatureInteraction('ports')
            toggleStatusBarItem('ports')
          }}
        >
          <Plug className="size-3.5" />
          {t('auto.components.status.bar.StatusBar.9659e38343', 'Ports')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('git-blame')}
          onCheckedChange={() => toggleStatusBarItem('git-blame')}
        >
          <GitCommitHorizontal className="size-3.5" />
          {t('editor.gitBlame.statusBarItem', 'Git Blame')}
        </DropdownMenuCheckboxItem>
        {showPlugins ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={togglePluginsSettings}>
              <Blocks className="size-3.5" />
              {t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')}
              {pluginsShortcut.length > 0 ? (
                <DropdownMenuShortcut>
                  <span className="inline-flex items-center gap-1">
                    {pluginsShortcut.map((combo) => (
                      <ShortcutKeyCombo
                        key={`${combo.doubleTap}:${combo.keys.join('+')}`}
                        keys={combo.keys}
                        doubleTap={combo.doubleTap}
                      />
                    ))}
                  </span>
                </DropdownMenuShortcut>
              ) : null}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
