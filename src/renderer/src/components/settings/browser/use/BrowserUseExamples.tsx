import { Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { brandName } from '../../../../../../shared/quibo/branding'

const EXAMPLE_PROMPTS: string[] = [
  'Using Orca CLI, open https://github.com/notifications and click the first unread pull request.',
  "Take a screenshot of my open Linear board with the Orca CLI and tell me what's blocked.",
  'With Orca CLI, go to our staging app, log in (my cookies are imported), and verify the checkout flow works.'
]

function showCopyError(error: unknown): void {
  toast.error(
    error instanceof Error
      ? error.message
      : translate('auto.components.settings.BrowserUseExamples.5ec620ccc4', 'Failed to copy.')
  )
}

export function BrowserUseExamples(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="rounded-xl border border-border/60 bg-card/50 p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="size-3.5 text-muted-foreground" />
        <p className="text-sm font-medium">
          {t('auto.components.settings.BrowserUseExamples.2a180694f7', 'Try it — example prompts')}
        </p>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t(
          'auto.components.settings.BrowserUseExamples.c5325e91f6',
          'Paste any of these into Claude Code, Codex, or another agent in a project where the skill is installed.'
        )}
      </p>
      <ul className="mt-3 space-y-2">
        {EXAMPLE_PROMPTS.map(brandName).map((prompt) => (
          <li
            key={prompt}
            className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/60 px-3 py-2"
          >
            <p className="min-w-0 flex-1 wrap-anywhere text-[11px] leading-relaxed text-foreground/90">
              {t('auto.components.settings.BrowserUseExamples.59722f31b4', '"')}
              {prompt}
              {t('auto.components.settings.BrowserUseExamples.b84807f228', '"')}
            </p>

            <CopyTextButton
              text={prompt}
              label={t(
                'auto.components.settings.BrowserUseExamples.1188e56af4',
                'Copy example prompt'
              )}
              onCopyError={showCopyError}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
