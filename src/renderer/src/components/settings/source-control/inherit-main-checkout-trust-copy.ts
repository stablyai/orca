// @protected-copy: folder trust setting copy.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getInheritMainCheckoutTrustTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.inherit-main-checkout-trust-copy.title',
    'Trust new worktrees like the main checkout'
  )
}

export function getInheritMainCheckoutTrustDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.inherit-main-checkout-trust-copy.description',
    "When Orca creates a worktree, Claude Code, Qoder and Qwen Code treat it as trusted if they already trust the repository's main checkout, so they don't stop to ask. An agent that doesn't trust the main checkout still asks."
  )
}

export function getInheritMainCheckoutTrustKeywords(): string[] {
  return searchKeywords([
    { key: 'auto.components.settings.git.search.inherit-trust-trust', fallback: 'trust' },
    {
      key: 'auto.components.settings.git.search.inherit-trust-worktree',
      fallback: 'worktree'
    },
    {
      key: 'auto.components.settings.git.search.inherit-trust-main-checkout',
      fallback: 'main checkout'
    },
    {
      key: 'auto.components.settings.git.search.inherit-trust-claude',
      fallback: 'claude',
      englishOnly: true
    },
    {
      key: 'auto.components.settings.git.search.inherit-trust-qoder',
      fallback: 'qoder',
      englishOnly: true
    },
    {
      key: 'auto.components.settings.git.search.inherit-trust-qwen',
      fallback: 'qwen',
      englishOnly: true
    }
  ])
}

export const INHERIT_MAIN_CHECKOUT_TRUST_SECTION_ID = 'git-inherit-main-checkout-trust'
