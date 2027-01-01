import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'

/** Asks before a custom ACP or CLI agent's saved entry is removed. */
export function useConfirmCustomAgentRemoval(
  hostLabel: string
): (name: string) => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return (name) =>
    confirm({
      title: t('settings.mcpServers.remove.title', 'Remove {{name}}?', { name }),
      description: t(
        'settings.chat.customAcp.removeDescription',
        'Orca deletes this agent’s command, environment variables and other settings on {{host}}. This cannot be undone.',
        { host: hostLabel }
      ),
      confirmLabel: t('common.remove', 'Remove'),
      confirmVariant: 'destructive'
    })
}
