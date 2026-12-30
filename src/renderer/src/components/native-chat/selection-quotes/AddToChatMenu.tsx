import { useMemo } from 'react'
import { EyeOff, Quote } from 'lucide-react'
import {
  hiddenCharacterRemovalNotice,
  stripHiddenPromptCharacters
} from '../../../../../shared/text/prompt-hidden-characters'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ReviewNotesSendMenuContent } from '@/components/editor/review-note-delivery/ReviewNotesSendMenuContent'
import { resolveMovedAgentPath } from '@/components/editor/review-note-delivery/notes-agent-checkout'
import { preventAgentSendTargetOutsideDismiss } from '@/components/browser-pane/annotate/delivery/prevent-agent-send-target-outside-dismiss'
import { setPointMenu, type OpenPointMenu, type AddToChatSource } from './add-to-chat-point-menu'

/** The notes target list, adding the quote unsent to the chat or new agent the user picks. */
function AddToChatTargets({
  worktreeId,
  quote,
  file,
  launchSource
}: AddToChatSource): React.JSX.Element {
  // A new agent opens where a new tab from this workspace would.
  const groupId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree'],
    (state) =>
      state.activeGroupIdByWorktree[worktreeId] ?? state.groupsByWorktree[worktreeId]?.[0]?.id ?? ''
  )
  const t = useTranslate()
  // Stripped once here, for every target the menu offers; the menu says what went.
  const { text, removed } = useMemo(() => stripHiddenPromptCharacters(quote), [quote])
  return (
    <>
      {removed ? (
        <p className="flex max-w-[320px] items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
          <EyeOff aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {hiddenCharacterRemovalNotice(removed, t)}
        </p>
      ) : null}
      <ReviewNotesSendMenuContent
        worktreeId={worktreeId}
        groupId={groupId}
        prompt={text}
        promptForAgent={(agent) => {
          if (!file) {
            return null
          }
          const toPath = resolveMovedAgentPath(useAppStore.getState(), worktreeId, agent)
          return toPath && stripHiddenPromptCharacters(file.quoteAs(toPath(file.path))).text
        }}
        mode="add-to-chat"
        launchSource={launchSource}
      />
    </>
  )
}

export function AddToChatSubmenu(props: AddToChatSource): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Quote />
        {t('components.native-chat.addSelectionToChat', 'Add to Chat')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-[220px]">
        <AddToChatTargets {...props} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function AddToChatPointMenu({ menu }: { menu: OpenPointMenu }): React.JSX.Element {
  return (
    <DropdownMenu
      // A new open replaces the old one in place rather than animating between points.
      key={`${menu.x}:${menu.y}:${menu.quote.length}`}
      open
      onOpenChange={(open) => {
        if (!open) {
          setPointMenu(null)
        }
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: menu.x, top: menu.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        className="min-w-[220px]"
        onInteractOutside={preventAgentSendTargetOutsideDismiss}
        onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
        onEscapeKeyDown={() => {
          menu.cancelled = true
        }}
        onCloseAutoFocus={(event) => {
          // The hidden anchor can't take focus back. A pick hands focus to the chosen agent and an
          // outside click to what was clicked; only Escape returns it to where the selection was.
          event.preventDefault()
          if (menu.cancelled && menu.returnFocus?.isConnected) {
            menu.returnFocus.focus()
          }
        }}
      >
        <AddToChatTargets {...menu} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
