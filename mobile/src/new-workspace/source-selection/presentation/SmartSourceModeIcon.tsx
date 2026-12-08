import { CaseSensitive, GitBranch, Sparkles } from 'lucide-react-native'
import type { SmartModeIcon } from '../mobile-smart-source-modes'
import { TaskProviderLogo } from '../../../components/icons/TaskProviderLogo'
import { Icon } from '../../../ui/icon'

// Provider modes use brand SVGs; neutral modes use lucide glyphs.
export function SmartSourceModeIcon({ icon, color }: { icon: SmartModeIcon; color: string }) {
  if (icon.type === 'provider') {
    return <TaskProviderLogo provider={icon.provider} size={16} color={color} />
  }
  if (icon.name === 'sparkles') {
    return <Icon icon={Sparkles} size={16} color={color} />
  }
  if (icon.name === 'git-branch') {
    return <Icon icon={GitBranch} size={16} color={color} />
  }
  return <Icon icon={CaseSensitive} size={16} color={color} />
}
