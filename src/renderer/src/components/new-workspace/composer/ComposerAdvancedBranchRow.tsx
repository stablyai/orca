import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { SmartWorkspaceNameSelection } from '../name-field/smart-workspace-name-field-model'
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
  // Why: a Jira URL can link in the background while a branch is being typed; that branch still applies.
  const keptForJira = sourceKind === 'jira' && (focused || Boolean(value))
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
