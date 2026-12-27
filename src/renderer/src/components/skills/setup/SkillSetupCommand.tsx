import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'

export function SkillSetupCommand({ command }: { command: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2 overflow-hidden rounded-md border border-border bg-muted/35 px-3 py-2">
      <code className="scrollbar-sleek min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs text-muted-foreground">
        {command}
      </code>
      <CopyTextButton
        text={command}
        size="icon-sm"
        className="shrink-0"
        label={t('auto.components.settings.AgentSkillSetupPanel.copyCommandAria', 'Copy command')}
        onCopyError={(error) =>
          toast.error(
            error instanceof Error
              ? error.message
              : t(
                  'auto.components.settings.AgentSkillSetupPanel.failedToCopyCommand',
                  'Failed to copy command.'
                )
          )
        }
      />
    </div>
  )
}
