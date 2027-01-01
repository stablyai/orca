import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import {
  MAX_DICTATION_TERMS,
  type DictationTerm
} from '#shared/speech/dictation/dictation-dictionary'
import {
  dictationImportKey,
  previewDictationImport
} from '#shared/speech/dictation/dictation-import'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Textarea } from '../../ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { DialogCancel } from '../../ui/dialog-parts'

export function DictationImportDialog({
  open,
  existing,
  initialText = '',
  onOpenChange,
  onImport
}: {
  open: boolean
  existing: readonly DictationTerm[]
  initialText?: string
  onOpenChange: (open: boolean) => void
  /** Resolves false when the terms weren't saved; the dialog then stays open with the pasted text. */
  onImport: (terms: DictationTerm[]) => boolean | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState(initialText)
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  // The list the save started from: `existing` already shows the unsaved terms while a repo write is in flight.
  const [savingFrom, setSavingFrom] = useState<readonly DictationTerm[] | null>(null)
  const saving = savingFrom !== null
  const baseline = savingFrom ?? existing
  const preview = useMemo(
    () => previewDictationImport(text, baseline, removed),
    [baseline, removed, text]
  )
  const { terms } = preview
  const close = () => {
    onOpenChange(false)
    setText('')
    setRemoved(new Set())
  }
  const submit = async () => {
    setSavingFrom(existing)
    const saved = await onImport(terms)
    setSavingFrom(null)
    if (saved) {
      close()
    }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent size="form" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.vocabulary.importTitle', 'Import word list')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.vocabulary.importDescription',
              'Paste one word per line, or a CSV with a misspelling and its correction on each row.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          {t(
            'components.settings.voice.vocabulary.importWisprFlow',
            'From Wispr Flow: open Dictionary, scroll to the end of the list, click in it, press {{selectAll}} and {{copy}}, then paste here.',
            isMacUserAgent()
              ? { selectAll: '⌘A', copy: '⌘C' }
              : { selectAll: 'Ctrl+A', copy: 'Ctrl+C' }
          )}
        </p>
        <Textarea
          autoFocus
          variant="code"
          className="min-h-28 resize-y"
          value={text}
          disabled={saving}
          onChange={(event) => {
            setText(event.target.value)
            setRemoved(new Set())
          }}
          placeholder={t(
            'components.settings.voice.vocabulary.importPlaceholder',
            'Orca\nWispr Flow\nWhisper → Wispr'
          )}
          aria-label={t('components.settings.voice.vocabulary.importText', 'Word list')}
        />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {t('components.settings.voice.vocabulary.importCount', '{{count}} words to add', {
              count: terms.length,
              defaultValue_one: '{{count}} word to add'
            })}
          </span>
          <span>
            {t(
              'components.settings.voice.vocabulary.importSkipped',
              'Skipped: {{duplicates}} duplicate, {{invalid}} invalid',
              { duplicates: preview.duplicates, invalid: preview.invalid }
            )}
          </span>
        </div>
        {preview.overCapacity > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'components.settings.voice.vocabulary.importOverCapacity',
              '{{skipped}} more left out: a vocabulary holds up to {{max}} entries.',
              { skipped: preview.overCapacity, max: MAX_DICTATION_TERMS }
            )}
          </p>
        ) : null}
        <ul className="max-h-44 space-y-1 overflow-y-auto scrollbar-sleek rounded-md border p-2 text-sm">
          {terms.map((entry) => (
            <li key={dictationImportKey(entry)} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                {entry.heardAs ? `${entry.heardAs} → ${entry.term}` : entry.term}
              </span>
              <Button
                type="button"
                variant="ghost-inset"
                size="icon-xs"
                disabled={saving}
                aria-label={t(
                  'components.settings.voice.vocabulary.removeImport',
                  'Remove {{term}}',
                  { term: entry.term }
                )}
                onClick={() => setRemoved(new Set([...removed, dictationImportKey(entry)]))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogCancel />
          <Button size="sm" disabled={saving || terms.length === 0} onClick={() => void submit()}>
            {t('components.settings.voice.vocabulary.importButton', 'Add {{count}} words', {
              count: terms.length,
              defaultValue_one: 'Add {{count}} word'
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
