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
  const selectedOption =
    activeSelectedIndex === null ? undefined : activeOptions[activeSelectedIndex]
  const selectedId = selectedOption ? getActiveOptionId(selectedOption) : null
  const selectionKey = activeSelectedIndex === null ? null : `${activeSelectedIndex}:${selectedId}`
  const scrolledSelectionKeyRef = useRef(selectionKey)
  // Why: the search box keeps focus, so arrow keys never scroll the menu to the Enter target. Opening the menu is not a selection change, so it does not scroll.
  useLayoutEffect(() => {
    if (scrolledSelectionKeyRef.current === selectionKey) {
      return
    }
    scrolledSelectionKeyRef.current = selectionKey
    const listbox = listboxRef.current
    if (!listbox || activeSelectedIndex === null) {
      return
    }
    // Why: the omnibox scrolls with the rows; wrapping to row 0 must bring it back so typing is not blind.
    if (activeSelectedIndex === 0) {
      listbox.closest('form')?.querySelector('input')?.scrollIntoView({ block: 'nearest' })
    }
    listbox.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({
      block: 'nearest'
    })
  }, [activeSelectedIndex, selectionKey])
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
