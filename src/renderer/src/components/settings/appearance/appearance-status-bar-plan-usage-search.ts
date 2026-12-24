import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export function getPlanUsageStatusBarToggles(): StatusBarToggleEntry[] {
  return [
    {
      id: 'kimi',
      title: translate('auto.components.settings.appearance.search.c29089716e', 'Kimi usage'),
      description: translate(
        'auto.components.settings.appearance.search.c927a155d5',
        'Show Kimi subscription usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.40e5c3c285', 'kimi'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.de586def95', 'subscription'],
        ['auto.components.settings.appearance.search.35565867cb', 'moonshot']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.kimiToggleDescription',
        'Subscription usage for the active workspace.'
      )
    },
    {
      id: 'minimax',
      title: translate('auto.components.settings.appearance.search.96e32c1118', 'MiniMax usage'),
      description: translate(
        'auto.components.settings.appearance.search.e46178eb1b',
        'Show MiniMax subscription usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.d16378a88f', 'minimax'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.de586def95', 'subscription'],
        ['auto.components.settings.appearance.search.d9e7cef86f', 'cookie'],
        ['auto.components.settings.appearance.search.25e51b62ee', 'rate limit']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.minimaxToggleDescription',
        'Subscription usage for the active workspace.'
      )
    },
    {
      id: 'antigravity',
      title: translate(
        'auto.components.settings.appearance.search.ba1f9d39a6',
        'Antigravity usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.antigravityUsageDescription',
        'Show Antigravity subscription usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.antigravityKeyword', 'antigravity'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.de586def95', 'subscription'],
        ['auto.components.settings.appearance.search.51b0ccd6a2', 'google']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.antigravityToggleDescription',
        'Subscription usage for the active workspace.'
      )
    },
    {
      id: 'grok',
      title: translate('auto.components.settings.appearance.search.ca64c95969', 'Grok usage'),
      description: translate(
        'auto.components.settings.appearance.search.e7d1b0f3a5',
        'Show Grok weekly credit usage from Grok CLI OAuth.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.d6c0a9e2f4', 'grok'],
        ['auto.components.settings.appearance.search.c5b9f8d1e3', 'xai'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.de586def95', 'subscription']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.grokToggleDescription',
        'Weekly credits used through your Grok CLI account.'
      )
    },
    {
      id: 'cursor',
      title: translate(
        'auto.components.settings.appearance.search.cursor.34f2b8c539',
        'Cursor usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.cursor.description',
        'Show Cursor plan usage from the Cursor sign-in on this computer.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.cursor.kw.cursor', 'cursor'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.de586def95', 'subscription']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.cursorToggleDescription',
        'Plan usage from your cursor-agent or Cursor IDE login.'
      )
    },
    {
      id: 'copilot',
      title: translate(
        'auto.components.settings.appearance.search.copilot.title',
        'GitHub Copilot usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.copilot.description',
        'Show GitHub Copilot CLI AI credits in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.copilot.kw.copilot', 'copilot'],
        ['auto.components.settings.appearance.search.copilot.kw.github', 'github'],
        ['auto.components.settings.appearance.search.copilot.kw.aic', 'ai credits'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        // Keeps the English title phrase findable after the title is translated.
        ['auto.components.settings.appearance.search.copilot.title', 'GitHub Copilot usage']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.copilotToggleDescription',
        'AI credits remaining on your Copilot CLI account.'
      )
    },
    {
      id: 'zcode',
      title: translate('auto.components.settings.appearance.search.183e6b8ef9', 'ZCode usage'),
      description: translate(
        'auto.components.settings.appearance.search.zcodeUsageDescription',
        'Show ZCode Coding Plan quota usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.zcode', 'zcode'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.zai', 'zai'],
        ['auto.components.settings.appearance.search.glm', 'glm']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.zcodeToggleDescription',
        'Coding Plan quota used.'
      )
    },
    {
      id: 'muse',
      title: translate('auto.components.settings.appearance.search.e8d2710689', 'Muse usage'),
      description: translate(
        'auto.components.settings.appearance.search.museUsageDescription',
        'Show Muse subscription quota in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.muse', 'muse'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.meta', 'meta']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.museToggleDescription',
        'Subscription quota from the Muse CLI.'
      )
    },
    {
      id: 'deepseek',
      title: translate(
        'auto.components.settings.appearance.search.deepseekTitle',
        'DeepSeek balance'
      ),
      description: translate(
        'auto.components.settings.appearance.search.deepseekDescription',
        'Show your DeepSeek API prepaid balance in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.deepseek', 'deepseek'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.balance', 'balance'],
        // Keeps the English title phrase findable after the title is translated.
        ['auto.components.settings.appearance.search.deepseekTitle', 'DeepSeek balance']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.deepseekToggleDescription',
        'Prepaid API balance.'
      )
    },
    {
      id: 'fireworks-nexus',
      title: translate(
        'auto.components.settings.appearance.search.fireworksNexusTitle',
        'Fireworks Nexus usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.fireworksNexusDescription',
        'Show your Fireworks Nexus plan usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.fireworks', 'fireworks'],
        ['auto.components.settings.appearance.search.fireworksNexus', 'nexus'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        // Keeps the English title phrase findable after the title is translated.
        ['auto.components.settings.appearance.search.fireworksNexusTitle', 'Fireworks Nexus usage']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.fireworksNexusToggleDescription',
        'Nexus plan usage.'
      )
    },
    {
      id: 'mistral-vibe',
      title: translate(
        'auto.components.settings.appearance.search.mistralVibeUsage',
        'Mistral Vibe usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.mistralVibeUsageDescription',
        'Show the Mistral Vibe monthly budget in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.mistral', 'mistral'],
        ['auto.components.settings.appearance.search.vibe', 'vibe'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.mistralVibeToggleDescription',
        'Monthly budget from the Vibe CLI.'
      )
    }
  ]
}
