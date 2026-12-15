import { getProviderUsageErrorMessage } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function getCommandWarningMessage(t: Translate): string {
  return t(
    'codexUsageCommand.unavailable',
    'Codex command is unavailable. Fix the command in Settings.'
  )
}

export function UsageCommandWarning({ p }: { p: ProviderRateLimits }): React.JSX.Element | null {
  const t = useTranslate()
  if (!p.usageMetadata?.commandWarning) {
    return null
  }
  return (
    <div role="status" className="text-2xs text-muted-foreground">
      {getCommandWarningMessage(t)}
      {p.status === 'ok' && p.usageMetadata.source === 'web' ? (
        <> {t('codexUsageCommand.webFallback', 'Usage was retrieved through the web fallback.')}</>
      ) : null}
    </div>
  )
}

export function getPanelCommandNotice(
  p: ProviderRateLimits,
  t: Translate,
  signInRequired: boolean
) {
  const diagnostic = p.usageMetadata?.commandWarning
  if (!diagnostic) {
    return { warning: null, commandError: undefined }
  }
  if (p.status === 'error' && !signInRequired) {
    const message = getCommandWarningMessage(t)
    if (diagnostic === p.error) {
      return { warning: null, commandError: message }
    }
    if (getProviderUsageErrorMessage(p, t) === message) {
      return { warning: null, commandError: undefined }
    }
  }
  return { warning: <UsageCommandWarning p={p} />, commandError: undefined }
}
