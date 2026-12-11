import { MessageSquareText, Package } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { localizeSkillUnavailableReason } from '../../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import { getPickerAnnotation, scopeLabel, PickerOptionButton } from './NativeChatPickerParts'
import { localizeSlashCommandDescription } from './native-chat-slash-command-descriptions'

export function NativeChatPickerOption({
  item,
  index,
  activeIndex,
  listboxId,
  activeItemRef,
  onChoose
}: {
  item: NativeChatPickerItem
  index: number
  activeIndex: number
  listboxId: string
  activeItemRef: React.MutableRefObject<HTMLButtonElement | null>
  onChoose: (item: NativeChatPickerItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const annotation = getPickerAnnotation(item, t)
  const description =
    item.kind === 'command'
      ? localizeSlashCommandDescription(item.name, item.description)
      : item.kind === 'prompt'
        ? item.preview
        : item.unavailableReason
          ? localizeSkillUnavailableReason(item.unavailableReason, t)
          : item.description
  const unavailable = item.kind === 'skill' && Boolean(item.unavailableReason)
  const Icon = item.kind === 'skill' ? Package : item.kind === 'prompt' ? MessageSquareText : null
  const trailing =
    item.kind === 'skill'
      ? scopeLabel(item.sources[0]?.sourceKind, t)
      : item.kind === 'prompt'
        ? item.host
        : undefined
  return (
    <PickerOptionButton
      id={`${listboxId}-option-${index}`}
      selected={index === activeIndex}
      activeItemRef={activeItemRef}
      onChoose={() => onChoose(item)}
      unavailable={unavailable}
      className={unavailable ? 'opacity-50' : undefined}
    >
      {Icon ? <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /> : null}
      <span className="min-w-0 flex-1">
        {item.kind === 'prompt' ? (
          <span className="block truncate text-xs font-medium">{item.name}</span>
        ) : (
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate font-mono text-chat-code font-medium">
              {item.token}
            </span>
            {item.argumentHint ? (
              <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                {item.argumentHint}
              </span>
            ) : null}
          </span>
        )}
        {description ? (
          <span className="block truncate text-xs text-muted-foreground">{description}</span>
        ) : null}
        {annotation ? (
          <span className="block break-all text-xs text-muted-foreground">{annotation}</span>
        ) : null}
      </span>
      {trailing ? (
        <span
          className="max-w-[40%] shrink-0 truncate pt-0.5 text-2xs text-muted-foreground"
          title={trailing}
        >
          {trailing}
        </span>
      ) : null}
    </PickerOptionButton>
  )
}
