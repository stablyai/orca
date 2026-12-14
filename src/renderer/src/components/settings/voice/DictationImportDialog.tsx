import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import type { DictationTerm } from '../../../../../shared/speech/dictation/dictation-dictionary'
import { previewDictationImport } from '../../../../../shared/speech/dictation/dictation-import'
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
  onImport: (terms: DictationTerm[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState(initialText)
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set())
  const preview = useMemo(() => previewDictationImport(text, existing), [existing, text])
  const terms = preview.terms.filter((_, index) => !removed.has(index))
  const close = (next: boolean) => {
    onOpenChange(next)
    if (!next) {
      setText('')
      setRemoved(new Set())
    }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="review" className="gap-3">
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.vocabulary.importTitle', 'Import word list')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.vocabulary.importDescription',
              'Paste words separated by lines, commas, semicolons, or tabs. Wispr Flow CSV accepts a word, or a misspelling and correction on each row.'
            )}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          className="min-h-28 resize-y font-mono text-xs"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setRemoved(new Set())
          }}
          placeholder={'Orca\nWispr Flow\nWhisper, Wispr'}
          aria-label={t('components.settings.voice.vocabulary.importText', 'Word list')}
        />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {t('components.settings.voice.vocabulary.importCount', '{{count}} words to add', {
              count: terms.length
            })}
          </span>
          <span>
            {t(
              'components.settings.voice.vocabulary.importSkipped',
              '{{duplicates}} duplicates and {{invalid}} invalid rows skipped',
              { duplicates: preview.duplicates, invalid: preview.invalid }
            )}
          </span>
        </div>
        <ul className="max-h-44 space-y-1 overflow-y-auto scrollbar-sleek rounded-md border p-2 text-sm">
          {preview.terms.map((entry, index) =>
            removed.has(index) ? null : (
              <li key={`${entry.term}-${entry.heardAs ?? ''}-${index}`} className="flex gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {entry.heardAs ? `${entry.heardAs} → ${entry.term}` : entry.term}
                </span>
                <button
                  type="button"
                  aria-label={t(
                    'components.settings.voice.vocabulary.removeImport',
                    'Remove {{term}}',
                    {
                      term: entry.term
                    }
                  )}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setRemoved(new Set([...removed, index]))}
                >
                  <X className="size-4" />
                </button>
              </li>
            )
          )}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            {t('components.settings.voice.vocabulary.cancelImport', 'Cancel')}
          </Button>
          <Button
            disabled={terms.length === 0}
            onClick={() => {
              onImport(terms)
              close(false)
            }}
          >
            {t('components.settings.voice.vocabulary.importButton', 'Add {{count}} words', {
              count: terms.length
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
