import { Circle, CircleCheck, CircleDot, type LucideIcon } from 'lucide-react-native'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { prStateIcon } from '../../source-control/review/status/pr-state-token'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { MobilePalette } from '../../theme/mobile-theme'

export type TaskItemStateGlyph = { icon: LucideIcon; color: string }

// The shape says issue or review and its state, coloured as desktop's task page and review icons.
function reviewGlyph(state: string, colors: MobilePalette): TaskItemStateGlyph {
  return {
    icon: prStateIcon(state),
    color: prStateColor(state === 'opened' ? 'open' : state, colors)
  }
}

function issueGlyph(state: string, colors: MobilePalette): TaskItemStateGlyph {
  if (state === 'closed') {
    return { icon: CircleCheck, color: colors.statusPurple }
  }
  if (state === 'open' || state === 'opened') {
    return { icon: CircleDot, color: colors.statusGreen }
  }
  return { icon: CircleDot, color: colors.textMuted }
}

export function taskItemStateGlyph(item: TaskItem, colors: MobilePalette): TaskItemStateGlyph {
  switch (item.provider) {
    case 'github':
      return item.source.type === 'pr'
        ? reviewGlyph(item.source.state, colors)
        : issueGlyph(item.source.state, colors)
    case 'gitlab':
      return item.source.type === 'mr'
        ? reviewGlyph(item.source.state, colors)
        : issueGlyph(item.source.state, colors)
    case 'gitea':
      return item.source.type === 'pr'
        ? reviewGlyph(
            item.source.draft && item.source.state === 'open' ? 'draft' : item.source.state,
            colors
          )
        : issueGlyph(item.source.state, colors)
    case 'gitlabTodo':
      return { icon: CircleDot, color: colors.accentBlue }
    case 'linear':
      return { icon: CircleDot, color: item.source.state.color || colors.textMuted }
    case 'jira': {
      const category = item.source.status.categoryKey
      if (category === 'done') {
        return { icon: CircleCheck, color: colors.statusGreen }
      }
      return category === 'indeterminate'
        ? { icon: CircleDot, color: colors.accentBlue }
        : { icon: Circle, color: colors.textSecondary }
    }
  }
}
