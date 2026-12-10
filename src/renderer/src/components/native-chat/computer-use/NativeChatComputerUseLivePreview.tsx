import { useState } from 'react'
import { MousePointerClick } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import type { ComputerLivePreviewScope } from '../../../../../shared/computer/computer-use-runtime-types'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import {
  clampComputerUsePreviewPosition,
  computerUsePreviewWidth,
  NativeChatComputerUsePreview,
  type ComputerUsePreviewPosition
} from './NativeChatComputerUsePreview'
import { useComputerUseLivePreview } from './use-computer-use-live-preview'

// The person's last choice, so the next preview opens the same way; window-only until they pick the screen.
let lastScope: ComputerLivePreviewScope = 'window'

function openComputerUseSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'computer-use', repoId: null })
  openSettingsPage()
}

/** Offers a live preview of the window a local chat's agent is using through computer use. */
export function NativeChatComputerUseLivePreview(props: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'isVisible'>
  chat: { isWorking: boolean; workingStartedAt: number | null | undefined }
}): React.JSX.Element | null {
  const t = useTranslate()
  const { sessionId, isVisible } = props.pane
  // A remote chat's agent acts on its host's screen, which this machine cannot show.
  const local = props.pane.target.kind === 'local'
  const windowVisible = useWindowStreamVisible()
  // Keyed by chat: a pane that switches chats must not carry the last chat's preview over.
  const [opened, setOpened] = useState<{
    sessionId: string
    position: ComputerUsePreviewPosition
    scope: ComputerLivePreviewScope
    shown: boolean
  } | null>(null)
  const placed = opened?.sessionId === sessionId ? opened : null
  const open = placed?.shown ? placed : null
  const poll = useComputerUseLivePreview(
    sessionId,
    local && props.chat.isWorking && isVisible,
    open && (windowVisible || !props.chat.isWorking) ? open.scope : null,
    props.chat.workingStartedAt
  )
  if (!local) {
    return null
  }
  const { target } = poll
  return (
    <>
      {target && props.chat.isWorking ? (
        <NativeChatComposerTabStrip data-native-chat-computer-use="">
          <MousePointerClick aria-hidden className="mt-1 size-3.5 shrink-0" />
          <p
            className="min-w-0 flex-1 truncate py-0.5"
            title={target.windowTitle || target.appName}
          >
            <span className="font-semibold text-foreground">
              {t('components.native-chat.computer-use-preview.strip-label', 'Computer use')}
            </span>{' '}
            {target.windowTitle ? `${target.appName} — ${target.windowTitle}` : target.appName}
          </p>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            aria-pressed={open !== null}
            // A mouse press keeps the caret in the composer; the keyboard still reaches the button.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              const bounds = event.currentTarget
                .closest('[data-native-chat-root]')
                ?.getBoundingClientRect()
              const scope = placed?.scope ?? lastScope
              // Reopening returns the panel to where the person last left it.
              const position = placed?.position ?? {
                x: (bounds?.right ?? window.innerWidth) - computerUsePreviewWidth(scope) - 16,
                y: (bounds?.top ?? 0) + 56
              }
              setOpened({
                sessionId,
                scope,
                position: clampComputerUsePreviewPosition(position, scope),
                shown: !open
              })
            }}
          >
            {open
              ? t('components.native-chat.computer-use-preview.hide', 'Hide live preview')
              : t('components.native-chat.computer-use-preview.show', 'Show live preview')}
          </Button>
        </NativeChatComposerTabStrip>
      ) : null}
      {open && isVisible ? (
        <NativeChatComputerUsePreview
          answer={poll.answer}
          target={target}
          ended={!props.chat.isWorking || !target}
          late={poll.late}
          scope={open.scope}
          onScopeChange={(scope) => {
            lastScope = scope
            setOpened({
              ...open,
              scope,
              position: clampComputerUsePreviewPosition(open.position, scope)
            })
          }}
          position={open.position}
          onMove={(position) => setOpened({ ...open, position })}
          onClose={() => setOpened({ ...open, shown: false })}
          onOpenPermissionSettings={openComputerUseSettings}
        />
      ) : null}
    </>
  )
}
