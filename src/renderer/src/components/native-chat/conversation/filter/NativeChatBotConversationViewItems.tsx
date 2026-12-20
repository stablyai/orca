import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator
} from '../../../ui/dropdown-menu'
import {
  setNativeChatBotConversationView,
  useNativeChatBotConversationView
} from './native-chat-bot-conversation-view'

/** A bot chat's Chat settings choice: show every turn, or only the owner's conversation. */
export function NativeChatBotConversationViewItems(): React.JSX.Element {
  const t = useTranslate()
  const view = useNativeChatBotConversationView()
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t('components.native-chat.conversationView.label', 'Show in bot chats')}
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={view}
        onValueChange={(value) =>
          setNativeChatBotConversationView(value === 'mine' ? 'mine' : 'all')
        }
      >
        <DropdownMenuRadioItem value="all" onSelect={(event) => event.preventDefault()}>
          {t('components.native-chat.conversationView.all', 'All')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="mine" onSelect={(event) => event.preventDefault()}>
          {t('components.native-chat.conversationView.mine', 'My conversation')}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  )
}
