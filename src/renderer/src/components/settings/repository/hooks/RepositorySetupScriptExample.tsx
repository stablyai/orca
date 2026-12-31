import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function RepositorySetupScriptExample({
  script,
  onUse
}: {
  script: string
  onUse: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 space-y-2">
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'settings.groupHooks.example',
          'Example: create a worktree in each repo (this machine only)'
        )}
      </p>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
        <code>{script}</code>
      </pre>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={onUse}>
          {t('settings.groupHooks.useExample', 'Use this example')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void window.api.ui.writeClipboardText(script)}
        >
          {t('common.copy', 'Copy')}
        </Button>
      </div>
    </div>
  )
}
