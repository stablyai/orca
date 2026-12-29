import { create } from 'zustand'
import { useId } from 'react'
import { FolderPlus, History } from 'lucide-react'
import { saveChatStartChoice } from '@/components/sidebar/threads/unified/save-unified-sidebar-view'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  hasNoChatStartChoice,
  type UnifiedSidebarView
} from '#shared/settings/unified-sidebar-view'

export type ChatStart = UnifiedSidebarView['newChatsStartIn']

// Until the next launch; only an answer is saved.
const useQuestionState = create(() => ({ suppressed: false }))

export function useAsksForDefaultPlace(): boolean {
  const unset = useAppStoreKey('settings', hasNoChatStartChoice)
  const suppressed = useQuestionState((state) => state.suppressed)
  return unset && !suppressed
}

/** Offers to keep the place just picked for every new chat. */
export function StartPageDefaultPlaceQuestion({
  startIn,
  onDone
}: {
  startIn: ChatStart
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const questionId = useId()
  const Icon = startIn === 'new' ? FolderPlus : History
  return (
    // As wide as the message box: a line of its own, less the chips' inset.
    <Card
      size="sm"
      role="group"
      aria-labelledby={questionId}
      className="mt-2 -ml-2 w-[calc(100%+0.5rem)]"
    >
      <div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-3 px-3.5">
        <div className="flex min-w-56 flex-1 gap-2.5">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <p id={questionId} className="text-[13px] font-medium">
              {startIn === 'new'
                ? t('startPage.alwaysStartNew', 'Always start in a new workspace?')
                : t('startPage.alwaysStartLast', 'Always start in your last workspace?')}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                'auto.components.sidebar.DeleteWorktreeDialog.2b56b35f53',
                'You can change this in Settings.'
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost-muted"
            size="sm-notice"
            onClick={() => {
              useQuestionState.setState({ suppressed: true })
              onDone()
            }}
          >
            {t('appRail.intro.notNow', 'Not now')}
          </Button>
          <Button
            type="button"
            size="sm-notice"
            onClick={() => {
              useQuestionState.setState({ suppressed: true })
              void saveChatStartChoice(startIn).finally(() =>
                useQuestionState.setState({ suppressed: false })
              )
              onDone()
            }}
          >
            {t('components.settings.voice.keepLoaded.always', 'Always')}
          </Button>
        </div>
      </div>
    </Card>
  )
}
