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
import { isAppRailOn } from '@/components/app-rail/app-rail-layout'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  ClaudeIcon,
  FireworksNexusIcon,
  MiniMaxIcon,
  OpenAIIcon,
  OpenCodeGoIcon
} from '../accounts/provider-icons'
import { useTranslate } from '@/i18n/use-translate'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import type { StatusBarController } from './use-status-bar-controller'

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
  // Plugins moved here from its status bar icon; with the app rail on it lives on the rail instead.
  const showPlugins =
    !useAppStoreFields(['settings', 'appRailIntroStage'], isAppRailOn) && !isPairedWebClientWindow()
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
        {isStatusBarItemAvailable('claude', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('claude')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('claude')
            }}
          >
            <ClaudeIcon size={14} />
            {t('auto.components.status.bar.StatusBar.3885eb74d8', 'Claude Usage')}
          </DropdownMenuCheckboxItem>
        )}
        {isStatusBarItemAvailable('codex', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('codex')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('codex')
            }}
          >
            <OpenAIIcon size={14} />
            {t('auto.components.status.bar.StatusBar.c0909c686e', 'Codex Usage')}
          </DropdownMenuCheckboxItem>
        )}
        {isStatusBarItemAvailable('gemini', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('gemini')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('gemini')
            }}
          >
            <AgentIcon agent="gemini" size={14} />
            {t('auto.components.status.bar.StatusBar.c1df0d67ec', 'Gemini Usage')}
          </DropdownMenuCheckboxItem>
        )}
        {isAntigravityStatusBarItemAvailable(
          detectedAgentIds,
          ownerUsage.rateLimits.antigravity,
          ownerUsage.rateLimits.antigravityTarget,
          (ownerUsage.rateLimits.antigravityAccounts?.length ?? 0) > 0
        ) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('antigravity')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('antigravity')
            }}
          >
            <AgentIcon agent="antigravity" size={14} />
            {t('auto.components.status.bar.StatusBar.antigravityUsageMenu', 'Antigravity Usage')}
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('opencode-go')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('opencode-go')
          }}
        >
          <OpenCodeGoIcon size={14} />
          {t('auto.components.status.bar.StatusBar.8c86cd77b0', 'OpenCode Go Usage')}
        </DropdownMenuCheckboxItem>
        {isStatusBarItemAvailable('kimi', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('kimi')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('kimi')
            }}
          >
            <AgentIcon agent="kimi" size={14} />
            {t('auto.components.status.bar.StatusBar.5e59007df4', 'Kimi Usage')}
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('minimax')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('minimax')
          }}
        >
          <MiniMaxIcon size={14} />
          {t('auto.components.status.bar.StatusBar.3bbf140864', 'MiniMax Usage')}
        </DropdownMenuCheckboxItem>
        {isStatusBarItemAvailable('grok', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('grok')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('grok')
            }}
          >
            <AgentIcon agent="grok" size={14} />
            {t('auto.components.status.bar.StatusBar.grokUsageMenu', 'Grok Usage')}
          </DropdownMenuCheckboxItem>
        )}
        {isZcodeStatusBarItemAvailable(
          detectedAgentIds,
          ownerUsage.rateLimits.zcodePlanApiKeyConfigured
        ) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('zcode')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('zcode')
            }}
          >
            <AgentIcon agent="zcode" size={14} />
            {t('auto.components.status.bar.StatusBar.zcodeUsageMenu', 'ZCode Usage')}
          </DropdownMenuCheckboxItem>
        )}
        {isStatusBarItemAvailable('muse', detectedAgentIds) && (
          <DropdownMenuCheckboxItem
            checked={statusBarItems.includes('muse')}
            onCheckedChange={() => {
              recordFeatureInteraction('usage-tracking')
              toggleStatusBarItem('muse')
            }}
          >
            <AgentIcon agent="muse" size={14} />
            {t('auto.components.status.bar.StatusBar.museUsageMenu', 'Muse Usage')}
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('mistral-vibe')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('mistral-vibe')
          }}
        >
          <AgentIcon agent="mistral-vibe" size={14} />
          {t('auto.components.status.bar.StatusBar.mistralVibeUsageMenu', 'Mistral Vibe Usage')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('cursor')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('cursor')
          }}
        >
          <AgentIcon agent="cursor" size={14} />
          {t('auto.components.status.bar.StatusBar.cursorUsageMenu', 'Cursor Usage')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('copilot')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('copilot')
          }}
        >
          <AgentIcon agent="copilot" size={14} />
          {t('auto.components.status.bar.StatusBar.copilotUsageMenu', 'Copilot Usage')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('deepseek')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('deepseek')
          }}
        >
          <AgentIcon agent="dsh" size={14} />
          {t('auto.components.status.bar.StatusBar.deepseekUsageMenu', 'DeepSeek Balance')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={statusBarItems.includes('fireworks-nexus')}
          onCheckedChange={() => {
            recordFeatureInteraction('usage-tracking')
            toggleStatusBarItem('fireworks-nexus')
          }}
        >
          <FireworksNexusIcon size={14} />
          {t(
            'auto.components.status.bar.StatusBar.fireworksNexusUsageMenu',
            'Fireworks Nexus Usage'
          )}
        </DropdownMenuCheckboxItem>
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
