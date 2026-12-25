import { WorktreeCardRowActionsMenu } from '@/components/sidebar/workspace-card/surface/WorktreeCardRowActionsMenu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getChatBehaviorEntriesByKey } from '@/components/settings/chat/chat-behavior-search'
import { useTranslate } from '@/i18n/use-translate'
import { hideNativeChatCardKind } from '../../messages/disclosure/native-chat-card-kind-hidden-toast'

/** The `…` on the card of a `#123` that chat linked itself. */
export function NativeChatBareReferenceMenu({
  onOpenChange,
  onSelect
}: {
  onOpenChange: (open: boolean) => void
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const stopLinking = () => {
    onSelect()
    void hideNativeChatCardKind(
      { nativeChatLinkBareGitHubReferences: false },
      getChatBehaviorEntriesByKey().bareGitHubReferences.targetSectionId,
      t(
        'components.native-chat.githubPeek.bareReferencesStopped',
        "Orca won't link numbers like #123 anymore"
      ),
      'behavior'
    )
  }
  return (
    <div className="absolute top-3.5 right-3 flex text-muted-foreground">
      <WorktreeCardRowActionsMenu
        label={t('auto.components.skills.SkillsPage.moreActions', 'More actions')}
        contentClassName="w-auto max-w-[calc(100vw-1rem)]"
        onOpenChange={onOpenChange}
      >
        <DropdownMenuItem onSelect={stopLinking}>
          {t(
            'components.native-chat.githubPeek.stopLinkingBareReferences',
            'Stop showing this preview for numbers like #123'
          )}
        </DropdownMenuItem>
      </WorktreeCardRowActionsMenu>
    </div>
  )
}
