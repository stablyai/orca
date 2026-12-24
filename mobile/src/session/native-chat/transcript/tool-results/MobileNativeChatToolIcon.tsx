import {
  Bot,
  Brain,
  CircleAlert,
  Code,
  Eye,
  Folder,
  Globe,
  ListChecks,
  MessageSquareMore,
  Pencil,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon
} from 'lucide-react-native'
import type { NativeChatToolIconName } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'

/** A tool's kind, or the alert a failed step shows in its place. */
export type MobileNativeChatToolGlyphName = NativeChatToolIconName | 'alert'

const GLYPHS: Record<MobileNativeChatToolGlyphName, LucideIcon> = {
  alert: CircleAlert,
  eye: Eye,
  search: Search,
  folder: Folder,
  'square-terminal': SquareTerminal,
  pencil: Pencil,
  globe: Globe,
  plug: Plug,
  bot: Bot,
  'list-checks': ListChecks,
  wrench: Wrench,
  'message-square-more': MessageSquareMore,
  brain: Brain,
  code: Code
}

export function MobileNativeChatToolGlyph({
  name,
  size,
  color
}: {
  name: MobileNativeChatToolGlyphName
  size: number
  color: string
}): React.JSX.Element {
  const Glyph = GLYPHS[name]
  return <Glyph size={size} color={color} strokeWidth={2} />
}
