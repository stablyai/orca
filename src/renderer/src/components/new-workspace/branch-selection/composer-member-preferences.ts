import type { MemberDraft } from './composer-member-base-branches-draft'

type Preferences = MemberDraft & { expanded: boolean }

// Use the same catalog for a restored selection, a live edit and the creation handoff.
export function reconcileMemberDraft(
  draft: MemberDraft,
  memberIds: readonly string[],
  requiredId?: string
): MemberDraft {
  const selected = draft.selectedGitMemberIds
  const members = new Set(memberIds)
  const included = selected && new Set(selected)
  const selectedGitMemberIds = memberIds.filter(
    (id) => !included || id === requiredId || included.has(id)
  )
  const overrides = Object.entries(draft.memberBaseBranches ?? {})
  const retained = overrides.filter(
    ([id, ref]) => members.has(id) && typeof ref === 'string' && ref.trim()
  )
  if (
    selected?.length === selectedGitMemberIds.length &&
    selectedGitMemberIds.every((id, index) => selected[index] === id) &&
    retained.length === overrides.length
  ) {
    return draft
  }
  return { selectedGitMemberIds, memberBaseBranches: Object.fromEntries(retained) }
}

export function readMemberPreferences(
  key: string,
  memberIds: readonly string[],
  requiredId?: string,
  initialSelection: 'all' | 'native' = 'all'
): Preferences {
  // A single Git project only needs a member draft if it previously had a saved selection.
  const defaults =
    initialSelection === 'native'
      ? { expanded: false }
      : { expanded: false, selectedGitMemberIds: [...memberIds] }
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
    const branches = saved.memberBaseBranches
    const draft = reconcileMemberDraft(
      {
        selectedGitMemberIds: selected,
        memberBaseBranches:
          branches && typeof branches === 'object' && !Array.isArray(branches) ? branches : {}
      },
      memberIds,
      requiredId
    )
    return {
      ...draft,
      expanded: saved.expanded === true || draft.selectedGitMemberIds?.length === 0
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
