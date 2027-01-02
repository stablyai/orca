import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { retainedDeletableSkillSelection } from '@/components/skills/deletion/skill-delete-selection'
import { retainedShareableSkillSelection } from '@/components/skills/sharing/skill-share-selection'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'

export type SkillsSelectionMode = 'share' | 'delete'

/** What the ticked skills are for, and which are ticked. */
export function useSkillsPageSelection(runtimeTarget: RuntimeClientTarget | null): {
  selectionMode: SkillsSelectionMode | null
  selectedSkillIds: Set<string>
  setSelectedSkillIds: Dispatch<SetStateAction<Set<string>>>
  enterSelection: (mode: SkillsSelectionMode) => void
  exitSelection: () => void
  dropMissingSkills: (skills: readonly DiscoveredSkill[], local: boolean) => void
} {
  const [selectionMode, setSelectionMode] = useState<SkillsSelectionMode | null>(null)
  const [selectedSkillIds, setSelectedSkillIds] = useState<Set<string>>(() => new Set())
  // Keep selection mode in a ref so changing modes cannot trigger discovery; mode changes already clear selection.
  const selectionModeRef = useRef(selectionMode)
  useEffect(() => {
    selectionModeRef.current = selectionMode
  }, [selectionMode])

  // Skill ids come only from the path, so a tick could move to the same path on another machine.
  useEffect(() => setSelectedSkillIds(new Set()), [runtimeTarget])

  const enterSelection = (mode: SkillsSelectionMode): void => {
    setSelectionMode(mode)
    setSelectedSkillIds(new Set())
  }
  const exitSelection = useCallback((): void => {
    setSelectionMode(null)
    setSelectedSkillIds(new Set())
  }, [])
  const dropMissingSkills = useCallback(
    (skills: readonly DiscoveredSkill[], local: boolean): void => {
      setSelectedSkillIds((current) =>
        selectionModeRef.current === 'delete'
          ? retainedDeletableSkillSelection(current, skills)
          : retainedShareableSkillSelection(current, skills, local)
      )
    },
    []
  )

  return {
    selectionMode,
    selectedSkillIds,
    setSelectedSkillIds,
    enterSelection,
    exitSelection,
    dropMissingSkills
  }
}
