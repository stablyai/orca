import { useMemo } from 'react'
import { Check } from 'lucide-react'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { getCodeBlockLanguages } from '@/components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'
import type { ComposerCodeLanguageRequest } from './native-chat-composer-markdown'
import { resolveComposerLanguage } from './native-chat-composer-markdown-decorations'

/** The language list under a composer code block's language button; picking rewrites the fence. */
export function NativeChatCodeLanguagePicker({
  request,
  onPick,
  onEscape,
  onClose
}: {
  request: ComposerCodeLanguageRequest | null
  onPick: (language: string) => void
  onEscape: () => void
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const anchor = useMemo(
    () => request && { current: { getBoundingClientRect: () => request.anchor } },
    [request]
  )
  if (!request || !anchor) {
    return null
  }
  const selectedLanguage = resolveComposerLanguage(request.language)
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent align="end" sideOffset={4} className="w-52" onEscapeKeyDown={onEscape}>
        <Command>
          <CommandInput
            placeholder={t('components.native-chat.composer.codeLanguageSearch', 'Language')}
          />
          <CommandList>
            <CommandEmpty>
              {t('components.native-chat.composer.codeLanguageNone', 'No language found')}
            </CommandEmpty>
            {getCodeBlockLanguages().map(({ value, label }) => (
              <CommandItem key={value || 'plain'} value={label} onSelect={() => onPick(value)}>
                <span className="flex-1">{label}</span>
                {value === selectedLanguage ? <Check className="size-3.5" /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
