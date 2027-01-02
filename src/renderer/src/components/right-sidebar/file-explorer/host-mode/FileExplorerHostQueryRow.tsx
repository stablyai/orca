import React from 'react'
import { ListFilter, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { ToggleButton } from '../content-search/SearchResultItems'
import {
  EXPLORER_QUERY_FIELD_CLASS,
  EXPLORER_QUERY_INPUT_CLASS
} from '../panel/explorer-query-field-class'
import { useFileExplorerHostModeContext } from './file-explorer-host-mode-context-value'

/** Host mode filters only the listed folder; workspace search stays scoped to Project mode. */
export function FileExplorerHostQueryRow(): React.JSX.Element {
  const t = useTranslate()
  const { filterQuery, setFilterQuery } = useFileExplorerHostModeContext()
  const label = t('fileExplorer.host.filter', 'Filter this folder')
  return (
    <div className="px-2 pt-0.5 pb-1.5">
      <div className={EXPLORER_QUERY_FIELD_CLASS} data-ignore-file-explorer-keys="true">
        <ListFilter className="size-3 shrink-0 text-muted-foreground/80" />
        <ImeInput
          type="text"
          className={EXPLORER_QUERY_INPUT_CLASS}
          aria-label={label}
          placeholder={label}
          value={filterQuery}
          onChange={(event) => setFilterQuery(event.currentTarget.value)}
          spellCheck={false}
        />
        {filterQuery ? (
          <ToggleButton
            onClick={() => setFilterQuery('')}
            title={t('fileExplorer.host.clearFilter', 'Clear filter')}
          >
            <X className="size-3" />
          </ToggleButton>
        ) : null}
      </div>
    </div>
  )
}
