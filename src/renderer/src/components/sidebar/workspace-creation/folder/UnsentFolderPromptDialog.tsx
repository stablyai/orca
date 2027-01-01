import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { useUnsentFolderPrompts } from '@/lib/workspace/creation/folder/unsent-folder-prompts'

export default function UnsentFolderPromptDialog({
  prompt
}: {
  prompt: string
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('auto.hooks.useComposerState.unsentFolderPrompt', 'Unsent prompt')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          useUnsentFolderPrompts.setState({ minimized: true })
          toast(title, {
            id: 'unsent-folder-prompts',
            duration: Infinity,
            dismissible: false,
            closeButton: false,
            action: {
              label: t('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
              onClick: () => useUnsentFolderPrompts.setState({ minimized: false })
            }
          })
        }
      }}
    >
      <DialogContent closeButtonVariant="minimize">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(
              'auto.hooks.useComposerState.unsentFolderPromptDescription',
              'The folder was created, but the agent did not start. Copy your prompt to use it in the new workspace.'
            )}
          </DialogDescription>
        </DialogHeader>
        <Textarea aria-label={title} value={prompt} readOnly rows={6} />
        <DialogFooter>
          <CopyTextButton
            text={prompt}
            label={t('components.agentSessionContinuation.copyPrompt', 'Copy prompt')}
            variant="outline"
            size="icon-sm"
          />
          <Button variant="ghost" onClick={() => useUnsentFolderPrompts.getState().discardFirst()}>
            {t('auto.hooks.useComposerState.discardFolderPrompt', 'Discard prompt')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
