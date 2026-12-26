import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { SmartWorkspaceNameSelection } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import {
  PROPERTY_INPUT_CLASS,
  PROPERTY_KEY_CLASS,
  PROPERTY_ROW_CLASS
} from './composer-property-row-classes'

export function ComposerAdvancedBranchRow({
  inputId,
  sourceKind,
  value,
  onValueChange
}: {
  inputId: string
  sourceKind: SmartWorkspaceNameSelection['kind'] | undefined
  value: string | undefined
  onValueChange: (value: string | undefined) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [focused, setFocused] = useState(false)
  const [shownForJira, setShownForJira] = useState(false)
  // Why: a Jira URL can link while a branch is being typed; hiding the row on blur would then shift the dialog under the next click.
  const keptForJira = sourceKind === 'jira' && (shownForJira || focused || Boolean(value))
  if (shownForJira !== keptForJira) {
    setShownForJira(keptForJira)
  }
  if (sourceKind && sourceKind !== 'branch' && !keptForJira) {
    return null
  }
  return (
    <div className={PROPERTY_ROW_CLASS}>
      <label htmlFor={inputId} className={PROPERTY_KEY_CLASS}>
        {t('auto.components.NewWorkspaceComposerCard.branch', 'Branch')}
      </label>
      <div className="flex min-w-0 items-center">
        <input
          id={inputId}
          type="text"
          value={value ?? ''}
          onChange={(event) => onValueChange(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={t('auto.components.NewWorkspaceComposerCard.branchAuto', 'Auto')}
          className={PROPERTY_INPUT_CLASS}
        />
      </div>
    </div>
  )
}
