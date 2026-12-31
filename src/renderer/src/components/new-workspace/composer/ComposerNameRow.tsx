import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  PROPERTY_INPUT_CLASS,
  PROPERTY_KEY_CLASS,
  PROPERTY_ROW_CLASS
} from './composer-property-row-classes'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

export function ComposerNameRow({
  name,
  onNameValueChange
}: Pick<NewWorkspaceComposerCardProps, 'name' | 'onNameValueChange'>): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  return (
    <div className={PROPERTY_ROW_CLASS}>
      <label htmlFor={inputId} className={PROPERTY_KEY_CLASS}>
        {t('auto.components.NewWorkspaceComposerCard.2688050e4b', 'Name')}
      </label>
      <div className="flex min-w-0 items-center">
        <input
          id={inputId}
          type="text"
          value={name}
          onChange={(event) => onNameValueChange(event.target.value)}
          placeholder={t('auto.components.NewWorkspaceComposerCard.0ee17638fe', 'Workspace name')}
          className={PROPERTY_INPUT_CLASS}
        />
      </div>
    </div>
  )
}
