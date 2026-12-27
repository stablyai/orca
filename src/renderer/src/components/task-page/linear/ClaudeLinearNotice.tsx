import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openLinearSettings } from '@/components/integrations/task-trackers/open-linear-settings'

export function ClaudeLinearNotice({ workspace }: { workspace: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
      <Info className="size-3.5 flex-none" />
      <span className="min-w-0">
        {t(
          'taskProviders.linear.claudeSource',
          '{{workspace}}, through Claude Code. Read only: creating, editing and commenting need an API key or Linear sign-in.',
          { workspace }
        )}
      </span>
      <Button variant="link" size="inlineText" onClick={openLinearSettings}>
        {t('taskProviders.linear.changeConnection', 'Change in Settings')}
      </Button>
    </div>
  )
}
