import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keyTokenFromInput } from '#shared/keybindings/input-key-identities'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import { SkillRow } from './SkillRow'
import { SkillDetailDialog } from './SkillDetailDialog'
import {
  isSkillShareEligible,
  selectedShareSkillNameKeys,
  skillShareEligibilityReason
} from '../sharing/skill-share-selection'
import {
  isSkillDeleteEligible,
  skillDeleteEligibilityReason
} from '../deletion/skill-delete-selection'

const OPTION_SELECTOR = '[role="option"]'

function moveOptionFocus(listbox: HTMLElement | null, from: HTMLElement, step: number): void {
  const options = [...(listbox?.querySelectorAll<HTMLElement>(OPTION_SELECTOR) ?? [])]
  options[options.indexOf(from) + step]?.focus()
}

function focusEdgeOption(listbox: HTMLElement | null, edge: 'first' | 'last'): void {
  const options = [...(listbox?.querySelectorAll<HTMLElement>(OPTION_SELECTOR) ?? [])]
  ;(edge === 'first' ? options.at(0) : options.at(-1))?.focus()
}

export function SkillsList({
  skills,
  allSkills,
  local,
  runtimeTarget,
  ownerHostId,
  agentByRootPath,
  sourceLabels,
  selectedIds,
  selectionMode,
  deleteSupported,
  deleteUnsupportedReason,
  onSelectedChange,
  onSelectResults,
  onShare,
  onDelete
}: {
  skills: readonly DiscoveredSkill[]
  allSkills: readonly DiscoveredSkill[]
  local: boolean
  runtimeTarget: RuntimeClientTarget | null
  /** Host the listed skill files live on. */
  ownerHostId: ExecutionHostId
  agentByRootPath: ReadonlyMap<string, string>
  sourceLabels: ReadonlyMap<string, string>
  selectedIds: ReadonlySet<string>
  selectionMode: 'share' | 'delete' | null
  /** Disable deletion with a reason until the target resolves and advertises skills.delete.v1. */
  deleteSupported: boolean
  deleteUnsupportedReason: string | null
  onSelectedChange: (skillId: string, selected: boolean) => void
  onSelectResults: (results: readonly DiscoveredSkill[]) => void
  onShare: (skills: DiscoveredSkill[]) => void
  onDelete: (skills: readonly DiscoveredSkill[]) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement>(null)
  // Anchor ranges by stable skill ID so filtering cannot silently move the anchor to another row.
  const anchorIdRef = useRef<string | null>(null)
  const [detailSkill, setDetailSkill] = useState<DiscoveredSkill | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)

  useEffect(() => {
    if (selectedIds.size === 0) {
      anchorIdRef.current = null
    }
  }, [selectedIds.size])

  const shareSkill = (skill: DiscoveredSkill): void => onShare([skill])
  const deleteSkill = (skill: DiscoveredSkill): void => {
    void onDelete([skill])
  }
  const revealSkill = async (skill: DiscoveredSkill): Promise<void> => {
    const result = await window.api.shell.openInFileManager(skill.skillFilePath, ownerHostId)
    if (!result.ok) {
      toast.error(t('auto.components.skills.SkillsPage.995fde8337', 'Could not reveal skill file'))
    }
  }
  const selectedNames = selectedShareSkillNameKeys(allSkills, selectedIds)
  const focusTargetId = skills.some((skill) => skill.id === focusedId) ? focusedId : skills[0]?.id

  const platform = getShortcutPlatform()

  const deleteReasonFor = (skill: DiscoveredSkill): string | null =>
    deleteSupported ? skillDeleteEligibilityReason(skill, t) : deleteUnsupportedReason

  const handleSelection = (index: number, selected: boolean, range: boolean): void => {
    const skill = skills[index]
    const anchorIndex = skills.findIndex((candidate) => candidate.id === anchorIdRef.current)
    if (range && selected && anchorIndex !== -1) {
      const [from, to] = [anchorIndex, index].sort((a, b) => a - b)
      onSelectResults(skills.slice(from, to + 1))
      return
    }
    anchorIdRef.current = skill.id
    onSelectedChange(skill.id, selected)
  }

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const option = event.currentTarget
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveOptionFocus(listRef.current, option, 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveOptionFocus(listRef.current, option, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusEdgeOption(listRef.current, 'first')
    } else if (event.key === 'End') {
      event.preventDefault()
      focusEdgeOption(listRef.current, 'last')
    } else if (
      selectionMode &&
      (platform === 'darwin' ? event.metaKey : event.ctrlKey) &&
      !event.altKey &&
      keyTokenFromInput(event, platform) === 'A'
    ) {
      event.preventDefault()
      onSelectResults(skills)
    }
  }

  return (
    <>
      <SkillDetailDialog
        runtimeTarget={runtimeTarget}
        skill={detailSkill}
        agentByRootPath={agentByRootPath}
        sourceLabels={sourceLabels}
        ownerHostId={ownerHostId}
        shareable={detailSkill ? isSkillShareEligible(detailSkill, local) : false}
        deletable={detailSkill ? deleteSupported && isSkillDeleteEligible(detailSkill) : false}
        deleteDisabledReason={detailSkill ? deleteReasonFor(detailSkill) : null}
        onOpenChange={(open) => {
          if (!open) {
            setDetailSkill(null)
          }
        }}
        onShare={() => {
          if (detailSkill) {
            shareSkill(detailSkill)
            setDetailSkill(null)
          }
        }}
        onDelete={() => {
          if (detailSkill) {
            deleteSkill(detailSkill)
            setDetailSkill(null)
          }
        }}
        onReveal={() => {
          if (detailSkill) {
            void revealSkill(detailSkill)
          }
        }}
      />
      <div
        ref={listRef}
        role="listbox"
        data-focus-behavior="page"
        aria-multiselectable={selectionMode !== null || undefined}
        aria-label={t('auto.components.skills.SkillsList.listLabel', 'Skills')}
        aria-orientation="vertical"
      >
        {skills.map((skill, index) => {
          const duplicateNameSelected =
            !selectedIds.has(skill.id) && selectedNames.has(skill.name.toLocaleLowerCase('en-US'))
          const shareEligible = isSkillShareEligible(skill, local)
          const deleteEligible = isSkillDeleteEligible(skill)
          const deleting = selectionMode === 'delete'
          return (
            <SkillRow
              key={skill.id}
              skill={skill}
              index={index}
              selectionMode={selectionMode !== null}
              selected={selectedIds.has(skill.id)}
              selectable={deleting ? deleteEligible : shareEligible && !duplicateNameSelected}
              shareable={shareEligible}
              deletable={deleteSupported && deleteEligible}
              deleteDisabledReason={deleteReasonFor(skill)}
              disabledLabel={
                deleting
                  ? t('auto.components.skills.SkillRow.notDeletable', 'Not deletable')
                  : t('auto.components.skills.SkillRow.notShareable', 'Not shareable')
              }
              // Remote sharing has one page-level cause; valid remote deletion keeps row-specific reasons.
              disabledReason={
                deleting
                  ? skillDeleteEligibilityReason(skill, t)
                  : local
                    ? skillShareEligibilityReason(skill, local, duplicateNameSelected, t)
                    : null
              }
              focusable={focusTargetId === skill.id}
              onFocus={setFocusedId}
              onOpenDetail={setDetailSkill}
              onSelectionChange={handleSelection}
              onShare={shareSkill}
              onDelete={deleteSkill}
              onReveal={revealSkill}
              ownerHostId={ownerHostId}
              onKeyDown={onListKeyDown}
            />
          )
        })}
      </div>
    </>
  )
}
