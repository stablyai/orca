import { Loader2, Lock } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useTranslate } from '@/i18n/use-translate'

type GeminiLiveApiKeyDialogProps = {
  open: boolean
  configured: boolean
  apiKeyDraft: string
  pending: boolean
  onOpenChange: (open: boolean) => void
  onApiKeyDraftChange: (value: string) => void
  onSave: () => void
  onClear: () => void
}

export function GeminiLiveApiKeyDialog({
  open,
  configured,
  apiKeyDraft,
  pending,
  onOpenChange,
  onApiKeyDraftChange,
  onSave,
  onClear
}: GeminiLiveApiKeyDialogProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.codexVoiceMode.geminiKeyDialogTitle', 'Gemini Live API key')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.codexVoiceMode.geminiKeyDialogDescription',
              'Used only for Gemini Live voice sessions on this host. Separate from Antigravity sign-in.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="gemini-live-api-key">
            {t('components.settings.voice.codexVoiceMode.geminiKeyLabel', 'Gemini API key')}
          </Label>
          <Input
            id="gemini-live-api-key"
            type="password"
            value={apiKeyDraft}
            placeholder={
              configured
                ? t(
                    'components.settings.voice.codexVoiceMode.geminiKeyConfiguredPlaceholder',
                    'API key configured'
                  )
                : t('components.settings.voice.codexVoiceMode.geminiKeyPlaceholder', 'AIza...')
            }
            disabled={pending}
            onChange={(event) => onApiKeyDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && apiKeyDraft.trim()) {
                onSave()
              }
            }}
          />
        </div>
        <p className="flex items-center gap-1.5 text-2xs text-muted-foreground/70">
          <Lock className="size-3 shrink-0" />
          {t(
            'components.settings.voice.codexVoiceMode.geminiKeyStorageNote',
            'Stored on the host in ~/.orca using Electron encrypted storage when available, and never exposed to the UI.'
          )}
        </p>
        <DialogFooter>
          {configured && (
            <Button variant="outline" disabled={pending} onClick={onClear}>
              {t('components.settings.voice.codexVoiceMode.geminiKeyClear', 'Clear key')}
            </Button>
          )}
          <Button disabled={pending || !apiKeyDraft.trim()} onClick={onSave}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('components.settings.voice.codexVoiceMode.geminiKeySave', 'Save key')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
