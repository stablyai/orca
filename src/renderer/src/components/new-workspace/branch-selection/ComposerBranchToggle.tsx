import { useRef } from 'react'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'

/** ComposerBranchChoice for the start page's one-line name row. */
export function ComposerBranchToggle({
  existingBranchName,
  reuseSelectedBranch,
  onReuseSelectedBranchChange,
  branchNameOverride,
  onBranchNameOverrideChange
}: {
  existingBranchName: string | undefined
  reuseSelectedBranch: boolean
  onReuseSelectedBranchChange: (next: boolean) => void
  branchNameOverride: string | undefined
  onBranchNameOverrideChange: (value: string | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const pickedNew = useRef(false)
  return (
    <>
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        aria-label={t('workspace.branchChoice.title', 'Branch for this worktree')}
        value={reuseSelectedBranch ? 'existing' : 'new'}
        onValueChange={(value) => {
          if (value) {
            pickedNew.current = value === 'new'
            onReuseSelectedBranchChange(value === 'existing')
          }
        }}
      >
        <ToggleGroupItem
          value="existing"
          title={t('startPage.useItsBranchHint', 'New commits go on {{branch}}', {
            branch: existingBranchName ?? ''
          })}
        >
          {t('startPage.useItsBranch', 'Use its branch')}
        </ToggleGroupItem>
        <ToggleGroupItem value="new">
          {t('workspace.branchChoice.new', 'New branch')}
        </ToggleGroupItem>
      </ToggleGroup>
      {reuseSelectedBranch ? null : (
        <Input
          ref={(node) => {
            // Only a click on New branch asks for its name; the branch may open here unasked.
            if (node && pickedNew.current) {
              pickedNew.current = false
              node.focus()
            }
          }}
          variant="code"
          surface="inline"
          className="h-6 w-28 min-w-0 flex-1"
          aria-label={t('workspace.branchChoice.newName', 'New branch name')}
          value={branchNameOverride ?? ''}
          onChange={(event) => onBranchNameOverrideChange(event.target.value)}
          placeholder={t('startPage.branchName', 'Branch name')}
          autoCapitalize="none"
          spellCheck={false}
        />
      )}
    </>
  )
}
