import { Activity, GitCommitHorizontal, Plug, Server } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import type { Translate } from '@/i18n/use-translate'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'

type StatusBarVisibilityItem = {
  id: StatusBarItem
  icon: React.ReactNode
  label: string
  /** Recorded when the item is toggled. */
  feature?: FeatureInteractionId
}

/** The status bar items this machine can show, in menu order. */
export function statusBarVisibilityItems(
  t: Translate,
  detectedAgentIds: TuiAgent[] | null,
  rateLimits: RateLimitState,
  disabledTuiAgents: readonly TuiAgent[] | undefined,
  canReadGeminiApp: boolean
): StatusBarVisibilityItem[] {
  const items: StatusBarVisibilityItem[] = [
    {
      id: 'claude',
      icon: <ClaudeIcon size={14} />,
      label: t('auto.components.status.bar.StatusBar.3885eb74d8', 'Claude Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'codex',
      icon: <OpenAIIcon size={14} />,
      label: t('auto.components.status.bar.StatusBar.c0909c686e', 'Codex Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'gemini-app',
      icon: <AgentIcon agent="gemini" size={14} />,
      label: t('geminiAppUsage.title', 'Gemini App usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'gemini',
      icon: <AgentIcon agent="gemini" size={14} />,
      label: t('auto.components.status.bar.StatusBar.c1df0d67ec', 'Gemini Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'antigravity',
      icon: <AgentIcon agent="antigravity" size={14} />,
      label: t('auto.components.status.bar.StatusBar.antigravityUsageMenu', 'Antigravity Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'opencode-go',
      icon: <OpenCodeGoIcon size={14} />,
      label: t('auto.components.status.bar.StatusBar.8c86cd77b0', 'OpenCode Go Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'kimi',
      icon: <AgentIcon agent="kimi" size={14} />,
      label: t('auto.components.status.bar.StatusBar.5e59007df4', 'Kimi Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'minimax',
      icon: <MiniMaxIcon size={14} />,
      label: t('auto.components.status.bar.StatusBar.3bbf140864', 'MiniMax Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'grok',
      icon: <AgentIcon agent="grok" size={14} />,
      label: t('auto.components.status.bar.StatusBar.grokUsageMenu', 'Grok Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'zcode',
      icon: <AgentIcon agent="zcode" size={14} />,
      label: t('auto.components.status.bar.StatusBar.zcodeUsageMenu', 'ZCode Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'muse',
      icon: <AgentIcon agent="muse" size={14} />,
      label: t('auto.components.status.bar.StatusBar.museUsageMenu', 'Muse Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'mistral-vibe',
      icon: <AgentIcon agent="mistral-vibe" size={14} />,
      label: t('auto.components.status.bar.StatusBar.mistralVibeUsageMenu', 'Mistral Vibe Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'cursor',
      icon: <AgentIcon agent="cursor" size={14} />,
      label: t('auto.components.status.bar.StatusBar.cursorUsageMenu', 'Cursor Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'copilot',
      icon: <AgentIcon agent="copilot" size={14} />,
      label: t('auto.components.status.bar.StatusBar.copilotUsageMenu', 'Copilot Usage'),
      feature: 'usage-tracking'
    },
    {
      id: 'deepseek',
      icon: <AgentIcon agent="dsh" size={14} />,
      label: t('auto.components.status.bar.StatusBar.deepseekUsageMenu', 'DeepSeek Balance'),
      feature: 'usage-tracking'
    },
    {
      id: 'ssh',
      icon: <Server className="size-3.5" />,
      label: t('auto.components.status.bar.StatusBar.24ac89df1a', 'Remote Hosts'),
      feature: 'ssh'
    },
    {
      id: 'resource-usage',
      icon: <Activity className="size-3.5" />,
      label: t('auto.components.status.bar.StatusBar.d1e1a7a6bf', 'Resource Manager'),
      feature: 'resource-manager'
    },
    {
      id: 'ports',
      icon: <Plug className="size-3.5" />,
      label: t('auto.components.status.bar.StatusBar.9659e38343', 'Ports'),
      feature: 'ports'
    },
    {
      id: 'git-blame',
      icon: <GitCommitHorizontal className="size-3.5" />,
      label: t('editor.gitBlame.statusBarItem', 'Git Blame')
    }
  ]
  return items.filter(({ id }) => {
    if (id === 'gemini-app') {
      return canReadGeminiApp
    }
    if (id === 'antigravity') {
      return isAntigravityStatusBarItemAvailable(
        detectedAgentIds,
        rateLimits.antigravity,
        rateLimits.antigravityTarget,
        (rateLimits.antigravityAccounts?.length ?? 0) > 0
      )
    }
    if (id === 'zcode') {
      return isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)
    }
    const limits = id === 'claude' || id === 'codex' || id === 'kimi' ? rateLimits[id] : null
    return isStatusBarItemAvailable(id, detectedAgentIds, limits, disabledTuiAgents)
  })
}
