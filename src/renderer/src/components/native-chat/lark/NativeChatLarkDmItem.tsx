// The composer under-row's Feishu/Lark note for a chat linked to a bot's DM. Lark replies answer
// only the owner's messages in the DM, so what is typed in Orca stays in Orca.
import { LarkIcon } from '@/components/icons/LarkIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

const FOOTER_TEXT =
  'min-w-0 overflow-x-clip text-ellipsis text-2xs whitespace-nowrap [text-box:trim-both_cap_alphabetic]'

export function NativeChatLarkDmItem({
  sessionId
}: {
  sessionId: string | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const linked = useAppStore(
    (state) =>
      sessionId !== undefined &&
      selectFolderWorkspaces(state).some((workspace) =>
        workspace.externalConversations?.some(
          (entry) => entry.sessionId === sessionId && entry.source === 'lark'
        )
      )
  )
  if (!linked) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="flex h-5.5 min-w-0 max-w-64 shrink items-center gap-1 rounded-md px-1.5 text-chat-foreground-faint outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <LarkIcon className="size-3 shrink-0 opacity-60 grayscale" aria-hidden />
          <span className={FOOTER_TEXT}>
            {t('components.native-chat.larkDm.only', 'Only in Orca')}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-64">
        {t(
          'components.native-chat.larkDm.tooltip',
          'Your Lark DM gets replies to what you send there. What you type here stays in Orca.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
