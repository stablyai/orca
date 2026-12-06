import { FilePenLine, Hand, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react-native'
import {
  AGENT_CHAT_PERMISSION_MODE_ICON_NAMES,
  isAgentChatPermissionMode
} from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode'
import { Icon } from '../../../../ui/icon'
import type { UiColors } from '../../../../ui/theme/tokens'

export function permissionChoiceColor(
  colors: UiColors,
  value: string | undefined
): string | undefined {
  return value === 'full-access' ? colors.warningText : undefined
}

export function permissionModeIcon(value: string): LucideIcon | undefined {
  if (!isAgentChatPermissionMode(value)) {
    return undefined
  }
  switch (AGENT_CHAT_PERMISSION_MODE_ICON_NAMES[value]) {
    case 'Hand':
      return Hand
    case 'FilePenLine':
      return FilePenLine
    case 'ShieldCheck':
      return ShieldCheck
    case 'ShieldAlert':
      return ShieldAlert
  }
}

export function permissionChoiceLeading(colors: UiColors, value: string): React.JSX.Element | null {
  const glyph = permissionModeIcon(value)
  return glyph ? (
    <Icon
      icon={glyph}
      size={20}
      color={permissionChoiceColor(colors, value) ?? colors.mutedForeground}
    />
  ) : null
}
