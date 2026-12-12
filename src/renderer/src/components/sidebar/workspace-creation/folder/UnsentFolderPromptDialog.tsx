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

export default function UnsentFolderPromptDialog({
  prompt,
  onClose
}: {
  prompt: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('auto.hooks.useComposerState.unsentFolderPrompt', 'Unsent prompt')
  return (
    <Dialog open>
      <DialogContent showCloseButton={false}>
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
          <Button variant="outline" onClick={onClose}>
            {t('auto.hooks.useComposerState.discardFolderPrompt', 'Discard prompt')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
