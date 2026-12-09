import { MousePointerClick } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ComputerLivePreviewTarget } from '../../../../../shared/computer/computer-live-preview-types'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'

/** The composer-edge row naming the window the running turn's agent uses, with the preview toggle. */
export function NativeChatComputerUseStrip(props: {
  target: ComputerLivePreviewTarget
  previewOpen: boolean
  onToggle: (toggle: HTMLElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { target } = props
  return (
    <NativeChatComposerTabStrip data-native-chat-computer-use="">
      <MousePointerClick aria-hidden className="mt-1 size-3.5 shrink-0" />
      <p className="min-w-0 flex-1 truncate py-0.5" title={target.windowTitle || target.appName}>
        <span className="font-semibold text-foreground">
          {t('components.native-chat.computer-use-preview.strip-label', 'Computer use')}
        </span>{' '}
        <span>{target.appName}</span>
        {target.windowTitle ? <span>{` — ${target.windowTitle}`}</span> : null}
      </p>
      <Button
        variant="ghost"
        size="xs"
        className="shrink-0"
        aria-pressed={props.previewOpen}
        // A mouse press keeps the caret in the composer; the keyboard still reaches the button.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => props.onToggle(event.currentTarget)}
      >
        {props.previewOpen
          ? t('components.native-chat.computer-use-preview.hide', 'Hide live preview')
          : t('components.native-chat.computer-use-preview.show', 'Show live preview')}
      </Button>
    </NativeChatComposerTabStrip>
  )
}
