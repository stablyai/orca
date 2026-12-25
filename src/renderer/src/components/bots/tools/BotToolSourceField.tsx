// @protected-copy scope=file
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'

// The source field as a growing box, for a pasted config: the input's look, many lines.
const SOURCE_BOX =
  'block max-h-60 min-h-9 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30 data-[code=true]:font-mono data-[code=true]:text-xs'

type SourceBox = HTMLInputElement | HTMLTextAreaElement

const isPaste = (event: React.ChangeEvent<SourceBox>): boolean =>
  event.nativeEvent instanceof InputEvent &&
  /^insertFrom(Paste|Drop)/.test(event.nativeEvent.inputType)

/** Enter submits a one-line box; a pasted config of many lines keeps it for a new line. */
function submitOnEnter(event: React.KeyboardEvent<SourceBox>): void {
  if (event.key !== 'Enter' || event.shiftKey || event.currentTarget.value.includes('\n')) {
    return
  }
  event.preventDefault()
  // A held key must not confirm the command it just read.
  if (!event.repeat) {
    event.currentTarget.form?.requestSubmit()
  }
}

/** Where a server URL or start command is pasted; with `words`, a whole config too. */
export function BotToolSourceField({
  value,
  onChange,
  onBlur,
  invalid,
  autoFocus,
  hintHidden,
  words
}: {
  value: string
  onChange: (text: string, pasted: boolean) => void
  onBlur: (event: React.FocusEvent<SourceBox>) => void
  invalid: boolean
  autoFocus: boolean
  hintHidden: boolean
  words?: { sourceLabel: string; sourceHint: string }
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <Label htmlFor="bot-tool-source">
        {words?.sourceLabel ??
          t('settings.bots.tools.details.sourceLabel', 'Server URL or start command')}
      </Label>
      {words ? (
        <ImeTextarea
          id="bot-tool-source"
          autoFocus={autoFocus}
          rows={1}
          spellCheck={false}
          value={value}
          data-code={/\n/.test(value)}
          aria-invalid={invalid}
          placeholder={t('settings.bots.tools.sourcePlaceholder', 'https://… or npx …')}
          className={SOURCE_BOX}
          onChange={(event) => onChange(event.target.value, isPaste(event))}
          onBlur={onBlur}
          onKeyDown={submitOnEnter}
        />
      ) : (
        <Input
          id="bot-tool-source"
          autoFocus={autoFocus}
          value={value}
          aria-invalid={invalid}
          placeholder={t('settings.bots.tools.sourcePlaceholder', 'https://… or npx …')}
          onChange={(event) => onChange(event.target.value, isPaste(event))}
          onBlur={onBlur}
          onKeyDown={submitOnEnter}
        />
      )}
      <p hidden={hintHidden} className="text-xs text-muted-foreground">
        {words?.sourceHint ??
          t(
            'settings.bots.tools.details.sourceHint',
            'Paste a server URL or start command, or enter the details yourself.'
          )}
      </p>
    </div>
  )
}
