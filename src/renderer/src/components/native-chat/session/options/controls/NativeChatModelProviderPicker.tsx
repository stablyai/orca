import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'

export function NativeChatModelProviderPicker({
  provider,
  busy,
  disabled,
  onSet
}: {
  provider: SessionOptionDescriptor
  busy: boolean
  disabled: boolean
  onSet: (value: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const label = t('components.native-chat.composer.modelProvider', 'Provider')
  if (provider.kind.type !== 'select') {
    return null
  }
  return (
    <NativeChatSessionOptionWriteGroup
      busy={busy}
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-1"
    >
      <span className="text-xs text-muted-foreground">{label}</span>
      <Select value={provider.kind.currentValue ?? ''} disabled={disabled} onValueChange={onSet}>
        <SelectTrigger aria-label={label} size="xs" className="max-w-2/3">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="end" onKeyDown={(event) => event.stopPropagation()}>
          {provider.kind.choices.map(({ value, label, description }) => (
            <SelectItem key={value} value={value} description={description}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </NativeChatSessionOptionWriteGroup>
  )
}
