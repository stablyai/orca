import React, { useLayoutEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { agentResultSetupOption } from './tab-agent-launch-options'
import { getActiveOptionId, type ActiveOption } from './tab-create-entry-active-option'
import type { TabEntryOption } from './tab-create-entry-classifier'
import {
  EntryActionRow,
  EntryStatusRow,
  RESULT_LISTBOX_ID,
  resultOptionDomId,
  type useEntrySetupSubmenu
} from './TabBarCreateEntryRow'

export function TabBarCreateEntryResults({
  error,
  switchError,
  selectionGuidance,
  hasStatusRows,
  hasResultRows,
  activeOptions,
  activeSelectedIndex,
  pinnedOptionId,
  statusOption,
  statusMessage,
  fileListLoading,
  setupSubmenu,
  terminalPending,
  disabled,
  pending,
  onClearSelectionGuidance,
  onSubmitOption
}: {
  error: string | null
  switchError: string | null
  selectionGuidance: string | null
  hasStatusRows: boolean
  hasResultRows: boolean
  activeOptions: ActiveOption[]
  activeSelectedIndex: number | null
  pinnedOptionId: string | null
  statusOption: TabEntryOption | undefined
  statusMessage: string
  fileListLoading: boolean
  setupSubmenu: ReturnType<typeof useEntrySetupSubmenu>
  terminalPending: boolean | undefined
  disabled: boolean
  pending: boolean
  onClearSelectionGuidance: () => void
  onSubmitOption: (option: ActiveOption) => void
}): React.JSX.Element {
  const statusLoading = fileListLoading || statusOption?.id === 'domain-loading'
  const listboxRef = useRef<HTMLDivElement>(null)
  // Why: focus stays in the search box, so arrow keys never scroll the menu. Only they pin an option; late results must not steal the user's scroll.
  useLayoutEffect(() => {
    const selected = listboxRef.current?.querySelector('[role="option"][aria-selected="true"]')
    if (pinnedOptionId === null || !selected) {
      return
    }
    selected.scrollIntoView({ block: 'nearest' })
    // Why last: the search box scrolls with the rows; wrapping to the first row must bring it back even past a status line.
    if (selected.id === resultOptionDomId(0)) {
      selected.closest('form')?.querySelector('input')?.scrollIntoView({ block: 'nearest' })
    }
  }, [pinnedOptionId])
  return (
    <>
      {/* Keep a mounted live region above usable rows so stale-target failures announce without removing other choices. */}
      <div role="status" className={hasStatusRows ? 'space-y-1' : undefined}>
        {error ? (
          <div id="tab-create-entry-error">
            <EntryStatusRow message={error} />
          </div>
        ) : null}
        {switchError ? <EntryStatusRow message={switchError} /> : null}
        {selectionGuidance ? <EntryStatusRow message={selectionGuidance} /> : null}
        {activeOptions.length > 0 && statusOption ? (
          <EntryStatusRow loading={statusLoading} message={statusMessage} />
        ) : null}
      </div>
      {hasResultRows ? (
        <div
          className={cn(hasStatusRows && 'mt-1')}
          id={RESULT_LISTBOX_ID}
          ref={listboxRef}
          role={activeOptions.length > 0 ? 'listbox' : undefined}
        >
          {activeOptions.length > 0 ? (
            activeOptions.map((option, index) => (
              <EntryActionRow
                key={getActiveOptionId(option)}
                id={resultOptionDomId(index)}
                option={option}
                selected={index === activeSelectedIndex}
                setupOpen={setupSubmenu.openId === getActiveOptionId(option)}
                onSetupOpenChange={(open) => setupSubmenu.change(getActiveOptionId(option), open)}
                onHover={() => setupSubmenu.hover(getActiveOptionId(option))}
                onUseAgent={
                  option.kind === 'agent' && option.option.pickerEntry
                    ? (draft) =>
                        onSubmitOption(agentResultSetupOption(option, draft, terminalPending))
                    : undefined
                }
                terminalPending={terminalPending}
                disabled={disabled || pending}
                loading={pending && index === activeSelectedIndex}
                onClick={() => {
                  onClearSelectionGuidance()
                  onSubmitOption(option)
                }}
              />
            ))
          ) : (
            <EntryStatusRow loading={statusLoading} message={statusMessage} />
          )}
        </div>
      ) : null}
    </>
  )
}
