import type { MemberDraft } from './composer-member-base-branches-draft'

type Preferences = MemberDraft & { expanded: boolean }

export function readMemberPreferences(
  key: string,
  memberIds: readonly string[],
  requiredId?: string
): Preferences {
  const defaults = { expanded: false, selectedGitMemberIds: [...memberIds] }
  try {
    const raw = localStorage.getItem(key)
    if (!raw) {
      return defaults
    }
    const saved: Preferences = JSON.parse(raw)
    const selected = saved.selectedGitMemberIds
    if (
      selected !== undefined &&
      (!Array.isArray(selected) || !selected.every((id) => typeof id === 'string'))
    ) {
      return defaults
    }
    const memberBaseBranches = Object.fromEntries(
      Object.entries(saved.memberBaseBranches ?? {}).filter(
        ([id, ref]) => memberIds.includes(id) && typeof ref === 'string' && ref.trim()
      )
    )
    // Never silently widen a previous selection if the project membership changed.
    const selectedGitMemberIds = selected
      ? memberIds.filter((id) => id === requiredId || selected.includes(id))
      : defaults.selectedGitMemberIds
    return {
      expanded: saved.expanded === true || selectedGitMemberIds.length === 0,
      selectedGitMemberIds,
      memberBaseBranches
    }
  } catch {
    return defaults
  }
}

export function saveMemberPreferences(key: string, preferences: Preferences): void {
  try {
    localStorage.setItem(key, JSON.stringify(preferences))
  } catch {
    // The active draft still works when storage is unavailable.
  }
}
