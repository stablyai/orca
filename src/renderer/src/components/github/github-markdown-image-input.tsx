import { useState, type RefObject } from 'react'
import { ImageIcon } from 'lucide-react'
import { useFieldError } from '@/components/ui/field-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import {
  getGitHubMarkdownImageUrlState,
  hasBoundedGitHubMarkdownImageUrlText
} from './github-markdown-image-url'

export function GitHubMarkdownImageInput({
  imageUrl,
  imageInputRef,
  setImageUrl,
  setImageInputOpen,
  insertImageUrl,
  disabled
}: {
  imageUrl: string
  imageInputRef: RefObject<HTMLInputElement | null>
  setImageUrl: (value: string) => void
  setImageInputOpen: (open: boolean) => void
  insertImageUrl: () => void
  disabled: boolean
}) {
  const t = useTranslate()
  const [attempted, setAttempted] = useState(false)
  const bounded = hasBoundedGitHubMarkdownImageUrlText(imageUrl)
  const status = attempted || !bounded ? getGitHubMarkdownImageUrlState(imageUrl).status : null
  const error = useFieldError(
    status === 'too-large'
      ? t(
          'auto.components.github.GitHubMarkdownComposer.imageUrlTooLarge',
          'Image URL is too large.'
        )
      : status === 'invalid'
        ? t(
            'auto.components.github.GitHubMarkdownComposer.ec6310b731',
            'Use an http:// or https:// image URL.'
          )
        : null
  )
  const submit = (): void => {
    setAttempted(true)
    insertImageUrl()
  }
  return (
    <form
      className="github-markdown-composer-image-row flex-wrap"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        {...error.props}
        ref={imageInputRef}
        aria-label={t('auto.components.editor.RichMarkdownToolbar.e935c6b61e', 'Image')}
        value={imageUrl}
        onChange={(event) => {
          setAttempted(false)
          setImageUrl(event.target.value)
        }}
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            event.stopPropagation()
            submit()
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setImageInputOpen(false)
          }
        }}
        placeholder={t('auto.components.github.GitHubMarkdownComposer.f24783f470', 'https://...')}
        disabled={disabled}
        density="compact"
        className="h-8 min-w-0 flex-1"
      />
      <Button type="submit" size="xs" disabled={disabled || !bounded}>
        {t('auto.components.github.GitHubMarkdownComposer.e3bd59143c', 'Insert')}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={() => setImageInputOpen(false)}>
        {t('auto.components.github.GitHubMarkdownComposer.015b4e607d', 'Cancel')}
      </Button>
      {error.hint ? <div className="basis-full">{error.hint}</div> : null}
    </form>
  )
}
