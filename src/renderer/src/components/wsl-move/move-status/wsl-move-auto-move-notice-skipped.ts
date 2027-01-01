/** What an automatic move's notice says of the projects that stayed on this computer. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  WslMoveNoticeSkipped,
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from '#shared/wsl-move/wsl-move-orchestrator-types'

/** A project's name in this window's lists; undefined until they load, or once it is gone. */
export type WslAutoMoveNoticeProjectName = (
  id: string,
  kind?: WslMoveNoticeSkipped['kind']
) => string | undefined

export const NAMES_SHOWN = 3

function isPathConflict({ reason }: WslMoveNoticeSkipped): boolean {
  return reason === 'host-path-conflict' || reason === 'move-path-duplicate'
}

/** What the move left on this computer, and what the user can do about each kind of reason. */
export function skippedText(
  distro: string,
  notice: Extract<WslMoveOrchestratorNotice, { kind: 'moved' | 'left-behind' }>,
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  const skipped = notice.skipped ?? []
  const conflicts = skipped.filter(isPathConflict)
  const blocked = skipped.filter((project) => !isPathConflict(project))
  const parts = [
    pathConflictText(distro, conflicts, nameOf),
    savedStateText(distro, blocked, nameOf),
    unlistedText(distro, notice.skippedMore ?? 0)
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' ') : null
}

/** The listed projects' names, or null before this window can name any. */
function namesText(
  skipped: readonly WslMoveNoticeSkipped[],
  count: number,
  limit: number,
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  return withMore(skipped.flatMap(({ id, kind }) => nameOf(id, kind) ?? []).slice(0, limit), count)
}

export function withMore(
  shown: readonly string[],
  count: number,
  t: Translate = translate
): string | null {
  const others = count - shown.length
  if (shown.length === 0) {
    return null
  }
  return others > 0
    ? t('wslMove.orchestrator.autoMovedNoticeSkippedNamesMore', '{{names}} and {{others}} more', {
        names: shown.join(', '),
        others
      })
    : shown.join(', ')
}

/** Moved workspaces the host doesn't show; null when there are none to name. */
export function unlistedWorkspacesText({
  distro,
  unlistedWorkspaces
}: WslMoveOrchestratorRecord): string | null {
  if (!unlistedWorkspaces) {
    return null
  }
  const count = unlistedWorkspaces.names.length + (unlistedWorkspaces.more ?? 0)
  return translate(
    'wslMove.orchestrator.unlistedWorkspaces',
    'Git no longer lists these workspaces, so the {{distro}} host doesn’t show them: {{names}}. Their folders are still in the distro.',
    {
      count,
      distro,
      names: withMore(unlistedWorkspaces.names.slice(0, NAMES_SHOWN), count),
      defaultValue_one:
        'Git no longer lists this workspace, so the {{distro}} host doesn’t show it: {{names}}. Its folder is still in the distro.'
    }
  )
}

/** Projects past the stored list: only their number was kept, not why each stayed. */
function unlistedText(distro: string, count: number): string | null {
  return count > 0
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeUnlisted',
        '{{count}} more projects also stayed on this computer. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} more project also stayed on this computer. Move projects on the {{distro}} host in Settings says why.'
        }
      )
    : null
}

function savedStateText(
  distro: string,
  skipped: readonly WslMoveNoticeSkipped[],
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  if (skipped.length === 0) {
    return null
  }
  const count = skipped.length
  const names = namesText(skipped, count, skipped.length, nameOf)
  return names
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeBlockedNamed',
        '{{count}} projects stayed on this computer because Orca can’t move some of their saved data yet: {{names}}. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          names,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because Orca can’t move some of its saved data yet: {{names}}. Move projects on the {{distro}} host in Settings says why.'
        }
      )
    : translate(
        'wslMove.orchestrator.autoMovedNoticeBlocked',
        '{{count}} projects stayed on this computer because Orca can’t move some of their saved data yet. Move projects on the {{distro}} host in Settings says why.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because Orca can’t move some of its saved data yet. Move projects on the {{distro}} host in Settings says why.'
        }
      )
}

/**
 * The projects whose folder is already a project on the host (or became one with this move): the
 * move never takes them on its own.
 */
function pathConflictText(
  distro: string,
  skipped: readonly WslMoveNoticeSkipped[],
  nameOf: WslAutoMoveNoticeProjectName
): string | null {
  if (skipped.length === 0) {
    return null
  }
  const count = skipped.length
  const names = namesText(skipped, count, NAMES_SHOWN, nameOf)
  return names
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeSkippedNamed',
        '{{count}} projects stayed on this computer because their folder is already a project on the WSL host: {{names}}. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.',
        {
          count,
          names,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because its folder is already a project on the WSL host: {{names}}. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.'
        }
      )
    : translate(
        'wslMove.orchestrator.autoMovedNoticeSkipped',
        '{{count}} projects stayed on this computer because their folder is already a project on the WSL host. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.',
        {
          count,
          distro,
          defaultValue_one:
            '{{count}} project stayed on this computer because its folder is already a project on the WSL host. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the {{distro}} host, then use Move projects on that host in Settings.'
        }
      )
}
