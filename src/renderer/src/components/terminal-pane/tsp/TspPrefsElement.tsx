// `prefs`: a native settings window — page nav, the program's search, sections of typed rows; children are previews.
import { useLayoutEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { readString } from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { TspNodeView } from './TspNodeView'
import { keepTerminalFocus } from './tsp-click-action'
import { TspNamedIcon } from './tsp-named-icon'
import { TspPrefsControl } from './TspPrefsControl'
import {
  readTspPrefsEditing,
  readTspPrefsPages,
  readTspPrefsSections,
  type TspPrefsRow
} from './tsp-prefs-props'
import { useTspDispatch, useTspNode } from './tsp-render-context'
import { useTranslate } from '@/i18n/use-translate'

/** The program's search field is a child `input` (omp: role `omp.prefs.search`); it draws in the head. */
function SearchSlot({ id }: { id: string }): React.JSX.Element | null {
  const child = useTspNode(id)
  return child?.kind === 'input' ? (
    <div className="w-64 text-xs">
      <TspNodeView id={id} />
    </div>
  ) : null
}

function PreviewSlot({ id }: { id: string }): React.JSX.Element | null {
  const child = useTspNode(id)
  return child && child.kind !== 'input' ? (
    <div className="rounded-lg border border-border bg-chat-canvas px-3 py-2">
      <TspNodeView id={id} />
    </div>
  ) : null
}

export function TspPrefsElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const { props } = node
  const dispatch = useTspDispatch()
  const sectionsRef = useRef<HTMLDivElement>(null)
  const pages = readTspPrefsPages(props)
  const sections = readTspPrefsSections(props)
  const editing = readTspPrefsEditing(props)
  const page = readString(props, 'page')
  const focus = readString(props, 'focus')
  const lead = readString(props, 'lead')
  const searching = (readString(props, 'query') ?? '').length > 0
  const pageLabel = pages.find((entry) => entry.id === page)?.label
  // One icon column for every page, even those whose icon Orca lacks.
  const navIcons = pages.some((entry) => entry.icon)

  useLayoutEffect(() => {
    const box = sectionsRef.current
    const row = focus
      ? box?.querySelector<HTMLElement>(`[data-tsp-row="${CSS.escape(focus)}"]`)
      : null
    if (!box || !row) {
      return
    }
    const boxRect = box.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < boxRect.top) {
      box.scrollTop -= boxRect.top - rect.top + 8
    } else if (rect.bottom > boxRect.bottom) {
      box.scrollTop += rect.bottom - boxRect.bottom + 8
    }
  }, [focus, page])

  const pressRow = (row: TspPrefsRow): void => {
    if (row.disabled === undefined) {
      dispatch({ ev: row.id === focus ? 'activate' : 'select', id: node.id, item: row.id })
    }
  }

  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="prefs"
      className="flex h-full min-h-0 flex-1 bg-popover text-popover-foreground"
    >
      <nav className="scrollbar-sleek flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-muted/30 p-2">
        <div className="px-2 pt-1.5 pb-3 text-sm font-semibold">{readString(props, 'title')}</div>
        {pages.map((entry, index) => (
          <div key={entry.id} className="contents">
            {entry.group && entry.group !== pages[index - 1]?.group ? (
              <div className="px-2 pt-3 pb-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                {entry.group}
              </div>
            ) : null}
            <button
              type="button"
              aria-current={entry.id === page && !searching ? 'page' : undefined}
              disabled={entry.disabled !== undefined}
              title={entry.disabled}
              className={cn(
                'flex h-7 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors disabled:opacity-50',
                entry.id === page && !searching
                  ? 'bg-accent font-medium text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
              onMouseDown={keepTerminalFocus}
              onClick={() => dispatch({ ev: 'action', id: node.id, act: 'page', value: entry.id })}
            >
              {navIcons ? (
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {entry.icon ? <TspNamedIcon name={entry.icon} className="size-4" /> : null}
                </span>
              ) : null}
              <span className="flex-1 truncate">{entry.label}</span>
              {entry.changed ? (
                <span className="text-2xs tabular-nums text-muted-foreground">{entry.changed}</span>
              ) : null}
            </button>
          </div>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-5">
          <span className="truncate text-base font-semibold">
            {searching
              ? t('components.terminal-pane.tsp.prefs.searchResults', 'Search results')
              : pageLabel}
          </span>
          <span className="flex-1" />
          {node.children.map((id) => (
            <SearchSlot key={id} id={id} />
          ))}
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={t('components.terminal-pane.tsp.prefs.close', 'Close')}
            className="-mr-2"
            onMouseDown={keepTerminalFocus}
            onClick={() => dispatch({ ev: 'action', id: node.id, act: 'close' })}
          >
            <X className="size-4" />
          </Button>
        </div>
        <div ref={sectionsRef} className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[720px] flex-col gap-6 px-8 py-6">
            {lead && !searching ? (
              <p className="text-settings-detail text-muted-foreground">{lead}</p>
            ) : null}
            {node.children.map((id) => (
              <PreviewSlot key={id} id={id} />
            ))}
            {sections.map((section) => (
              <section key={section.id} className="flex flex-col gap-2">
                <h3 className="text-settings-heading font-semibold">
                  {section.title}
                  {searching && section.page ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {pages.find((entry) => entry.id === section.page)?.label ?? section.page}
                    </span>
                  ) : null}
                </h3>
                <div className="divide-y divide-border rounded-lg border border-border">
                  {section.rows.map((row) => (
                    <div
                      key={row.id}
                      data-tsp-row={row.id}
                      data-focused={row.id === focus || undefined}
                      className={cn(
                        'flex min-h-11 items-center gap-4 px-5 py-2.5 transition-colors first:rounded-t-lg last:rounded-b-lg',
                        row.id === focus ? 'bg-accent/60' : 'hover:bg-accent/30',
                        row.disabled !== undefined && 'opacity-60'
                      )}
                      title={row.disabled}
                      onMouseDown={keepTerminalFocus}
                      onClick={(event) => {
                        // Controls send their own events; the rest of the row picks it.
                        if (!(event.target instanceof Element && event.target.closest('button'))) {
                          pressRow(row)
                        }
                      }}
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 text-sm">
                          {row.label}
                          {row.changed ? (
                            <button
                              type="button"
                              aria-label={t(
                                'components.terminal-pane.tsp.prefs.resetRow',
                                'Reset {{label}}',
                                { label: row.label }
                              )}
                              disabled={row.disabled !== undefined}
                              title={
                                row.defaultLabel
                                  ? t(
                                      'components.terminal-pane.tsp.prefs.changedFromDefault',
                                      'Changed · default {{value}} · click to reset',
                                      { value: row.defaultLabel }
                                    )
                                  : t(
                                      'components.terminal-pane.tsp.prefs.changed',
                                      'Changed · click to reset'
                                    )
                              }
                              className="size-1.5 shrink-0 rounded-full bg-foreground/60 hover:bg-foreground"
                              onMouseDown={keepTerminalFocus}
                              onClick={() =>
                                dispatch({ ev: 'change', id: node.id, item: row.id, value: null })
                              }
                            />
                          ) : null}
                        </span>
                        {row.hint ? (
                          <span className="text-settings-detail text-muted-foreground">
                            {row.hint}
                          </span>
                        ) : null}
                        {row.warning ? (
                          <span className="text-xs text-status-warning-text">{row.warning}</span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 justify-end">
                        <TspPrefsControl
                          nodeId={node.id}
                          row={row}
                          editing={editing}
                          send={dispatch}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
