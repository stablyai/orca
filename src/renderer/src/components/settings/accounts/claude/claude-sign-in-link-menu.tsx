import { copySignInLink } from '../sign-in/copy-sign-in-link'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { canCopyClaudeSignInLink } from '../../../../../../shared/agent-accounts/claude/claude-sign-in-link'

export function canOfferClaudeSignInLink(runtime: 'host' | 'wsl' | undefined): boolean {
  return canCopyClaudeSignInLink(navigator.userAgent.includes('Windows'), runtime)
}

/** With `copyLink`, copies the just-started sign-in's link once Claude hands it over. */
export function withCopiedClaudeLink(
  copyLink: boolean,
  signIn: Promise<ClaudeRateLimitAccountsState>,
  receive: (link: string) => void = copySignInLink,
  onMissing?: () => void
): Promise<ClaudeRateLimitAccountsState> {
  if (!copyLink) {
    return signIn
  }
  void window.api.claudeAccounts
    .waitForSignInLink()
    .then((link) => {
      if (!link) {
        onMissing?.()
        return
      }
      receive(link)
    })
    .catch((error: unknown) => {
      console.warn('Could not copy the Claude sign-in link:', error)
      toast.error(translate('accounts.claude.signInLinkCopyFailed', 'Could not copy the link.'))
    })
  return signIn
}
