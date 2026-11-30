import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

/** The only row action for a pull request outside every project: it has no repo to start a workspace in. */
export function TaskPageGitHubRowOpenInBrowserButton({ url }: { url: string }): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.TaskPage.c1d1600362', 'Open in browser')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={(event) => {
            event.stopPropagation()
            openAppHttpLink(url, { event })
          }}
          // The row opens the PR page on Enter and Space; this button's own activation must win.
          onKeyDown={(event) => event.stopPropagation()}
          aria-label={label}
        >
          <ExternalLink className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
