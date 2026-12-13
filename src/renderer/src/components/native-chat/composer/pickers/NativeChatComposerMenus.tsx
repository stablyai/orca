import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { NativeChatMentionMenu, NativeChatPickerMenu } from './NativeChatAutocompleteMenus'
import { NativeChatWorkspacePickerMenu } from './NativeChatWorkspacePickerMenu'
import type { NativeChatMentionFiles } from './use-native-chat-mention-files'
import type { NativeChatWorkspacePickerState } from './use-native-chat-workspace-command'

/** The open `/` or `@` list above a composer. */
export function NativeChatComposerMenus({
  autocomplete,
  workspacePicker,
  mention,
  activeIndex,
  listboxId,
  onChooseItem,
  onRetrySkills,
  onChooseMention,
  onHoverMention
}: {
  autocomplete: ComposerAutocomplete
  workspacePicker?: NativeChatWorkspacePickerState
  mention: NativeChatMentionFiles
  activeIndex: number
  listboxId: string
  onChooseItem: (item: NativeChatPickerItem) => void
  onRetrySkills: () => void
  onChooseMention: (path: string) => void
  onHoverMention?: (index: number) => void
}): React.JSX.Element | null {
  if (workspacePicker?.open) {
    return <NativeChatWorkspacePickerMenu workspacePicker={workspacePicker} listboxId={listboxId} />
  }
  if (autocomplete.mode === 'slash') {
    return (
      <NativeChatPickerMenu
        autocomplete={autocomplete}
        activeIndex={activeIndex}
        listboxId={listboxId}
        onChoose={onChooseItem}
        onRetry={onRetrySkills}
      />
    )
  }
  if (autocomplete.mode === 'mention') {
    return (
      <NativeChatMentionMenu
        mention={mention}
        activeIndex={activeIndex}
        listboxId={listboxId}
        onChoose={onChooseMention}
        onHover={onHoverMention}
      />
    )
  }
  return null
}
