import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'

/** Tells what a container changes for the new workspace. True when the user agrees. */
export function useConfirmContainer(): (projectName: string) => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return (projectName) =>
    confirm({
      title: t('containerHost.confirmTitle', 'Run this workspace in a container?'),
      description: t(
        'containerHost.confirmDescription',
        'Your files stay where they are. Claude, terminals and git of this workspace run in its own container. Agents there can change all files of {{name}} and use the internet. When you delete the workspace, Orca deletes the container with its chats and tools. All containers share one Claude sign-in. They also get the GitHub sign-in of this Mac, so agents there can change all your GitHub repos.',
        { name: projectName }
      ),
      confirmLabel: t('containerHost.confirm', 'Run in container')
    })
}
