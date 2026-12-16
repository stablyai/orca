import { useCallback, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useBotComputerLabel } from './use-bot-host-label'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../native-chat/drafts/native-chat-composer-draft-store'
import { moveNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-move'
import {
  botGroupDraftScopeKey,
  legacyBotGroupDraftScopeKey
} from '../native-chat/drafts/native-chat-draft-scope'

/** Old group drafts usually carry no computer. Let the author choose their destination. */
export function BotGroupDraftRecovery({
  group,
  roomId,
  title
}: {
  group: BotGroup
  roomId: string
  title?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const computer = useBotComputerLabel(group.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const scope = legacyBotGroupDraftScopeKey(roomId)
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(scope, listener),
    [scope]
  )
  const draft = useSyncExternalStore(subscribe, () => readNativeChatComposerDraft(scope))
  const [dismissed, setDismissed] = useState(false)
  const workspaceId = folderWorkspaceKey(group.folderWorkspaceId)
  if (
    dismissed ||
    (!draft.text && !draft.images.length) ||
    (draft.owner &&
      (draft.owner.executionHostId !== group.hostId || draft.owner.workspaceId !== workspaceId))
  ) {
    return null
  }

  const restore = () => {
    if (readNativeChatComposerDraft(scope) !== draft) {
      return
    }
    moveNativeChatComposerDraft(scope, botGroupDraftScopeKey(roomId, group.hostId), {
      workspaceId,
      executionHostId: group.hostId
    })
  }
  return (
    <div className="mx-auto w-full max-w-(--chat-content-max-width) px-4 pt-2">
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-card-foreground">
        <span className="min-w-0 grow basis-32 [overflow-wrap:anywhere]">
          {t('bots.groups.earlierDraft', 'An earlier draft is available.')}
        </span>
        <Dialog>
          <DialogTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              className="h-auto min-h-6 max-w-full whitespace-normal [overflow-wrap:anywhere]"
            >
              {t('bots.groups.reviewDraft', 'Review draft')}
            </Button>
          </DialogTrigger>
          <DialogContent size="confirm" initialFocus="cancel">
            <DialogHeader>
              <DialogTitle>{t('bots.groups.restoreDraftTitle', 'Restore this draft?')}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {t(
                  'bots.groups.restoreDraftDestination',
                  'Add it to {{room}} on {{computer}}. You can edit it before sending.',
                  { room: title ?? group.name, computer }
                )}
              </DialogDescription>
            </DialogHeader>
            <div
              dir="auto"
              className="scrollbar-sleek max-h-40 select-text overflow-y-auto rounded-md border border-border bg-muted p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {draft.text}
              {draft.images.map((image) => (
                <div key={image.id}>{image.unavailableName ?? basename(image.path)}</div>
              ))}
            </div>
            <DialogFooter>
              <DialogCancel />
              <Button size="sm" onClick={restore}>
                {t('bots.groups.restoreDraft', 'Restore draft')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t('components.native-chat.notices.dismiss', 'Dismiss')}
          onClick={() => setDismissed(true)}
        >
          <X />
        </Button>
      </div>
    </div>
  )
}
