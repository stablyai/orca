import { View } from 'react-native'
import { Folder, FolderPlus, GitBranch, House } from 'lucide-react-native'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { newWorktreeFormStylesSheet } from '../creation/forms/new-worktree-form-styles'
import type { LauncherPlace } from './launcher-places'

export function LauncherProjectDot({ color }: { color: string }) {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  return <View style={[styles.repoDot, { backgroundColor: color }]} />
}

/** Null is a workspace still to be made. */
export function LauncherPlaceIcon({
  place,
  isGit,
  size = 17
}: {
  place: LauncherPlace | null
  isGit: boolean
  size?: number
}) {
  const colors = useMobileColors()
  const Icon = !place ? FolderPlus : place.isMainWorktree ? House : isGit ? GitBranch : Folder
  return <Icon size={size} color={colors.textSecondary} strokeWidth={2} />
}
