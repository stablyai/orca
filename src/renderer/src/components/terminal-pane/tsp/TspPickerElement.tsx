// `picker`: a data-driven sheet (models, sessions, …). The program drives keys and selection; pointers send select/activate/action/range.
import { useCallback, useRef } from 'react'
import { Loader2, X } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readStringArray,
  readText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import { TspLayerSheet, type TspSheetAnchor } from './TspLayerSheet'
import { TspNamedIcon } from './tsp-named-icon'
import {
  TspPickerActionBar,
  TspPickerHeadActions,
  TspPickerLevel,
  TspPickerSearch,
  TspPickerScopes,
  TspPickerTabs,
  type TspPickerSend
} from './TspPickerChrome'
import { TspPickerList } from './TspPickerList'
import {
  readTspPickerActions,
  readTspPickerChoices,
  readTspPickerColumns,
  readTspPickerEntries,
  readTspPickerLevel,
  readTspPickerWindow,
  type TspPickerItemView
} from './tsp-picker-props'
import { useTspDispatch, useTspRenderContext } from './tsp-render-context'
import { useTranslate } from '@/i18n/use-translate'

const LAYOUTS = ['rows', 'cards', 'timeline', 'tree', 'tiles'] as const
const COUNT_FORMAT = new Intl.NumberFormat('en')
/** A second press on the same row within this many ms is a double click. */
const DOUBLE_PRESS_MS = 500

function readPickerAnchor(node: TspDocNode): TspSheetAnchor {
  if (node.props.anchor === 'composer') {
    return { type: 'dock' }
  }
  const anchor = readRecord(node.props, 'anchor')
  const caret = anchor ? readString(anchor, 'caret') : undefined
  return caret ? { type: 'caret', editorId: caret } : 'center'
}

function PickerBody({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const { props } = node
  const dispatch = useTspDispatch()
  const lastPressed = useRef<{ item: string; at: number } | null>(null)
  const send: TspPickerSend = useCallback(
    (act, value) =>
      dispatch(
        value === undefined
          ? { ev: 'action', id: node.id, act }
          : { ev: 'action', id: node.id, act, value }
      ),
    [dispatch, node.id]
  )
  const selected = readString(props, 'selected')
  const onPress = useCallback(
    (item: TspPickerItemView) => {
      // A press on the highlighted row, or a double click on any row, accepts it.
      const now = Date.now()
      const last = lastPressed.current
      const double = last !== null && last.item === item.id && now - last.at <= DOUBLE_PRESS_MS
      if (item.id === selected || double) {
        dispatch({ ev: 'activate', id: node.id, item: item.id })
      } else {
        dispatch({ ev: 'select', id: node.id, item: item.id })
      }
      lastPressed.current = double ? null : { item: item.id, at: now }
    },
    [dispatch, node.id, selected]
  )
  const onRange = useCallback(
    (from: number, to: number) => dispatch({ ev: 'range', id: node.id, from, to }),
    [dispatch, node.id]
  )

  const title = readString(props, 'title')
  const subtitle = readText(props, 'subtitle')
  const icon = readString(props, 'icon')
  const query = props.query === null ? null : (readString(props, 'query') ?? '')
  const search = readEnum(props, 'search', ['head', 'list', 'none', 'bar'] as const) ?? 'head'
  const placeholder =
    readString(props, 'placeholder') ?? (title ? `Search ${title.toLowerCase()}` : 'Search')
  const layout = readEnum(props, 'layout', LAYOUTS) ?? 'rows'
  const entries = readTspPickerEntries(props)
  const window = readTspPickerWindow(props)
  const actions = readTspPickerActions(props)
  const headActions = actions.filter((action) => action.head)
  const barActions = actions.filter((action) => !action.head)
  const scopes = readTspPickerChoices(props, 'scopes')
  const tabs = readTspPickerChoices(props, 'tabs')
  const strip = readRecord(props, 'strip')
  const stripItems = readTspPickerChoices(strip, 'items')
  const level = readTspPickerLevel(props)
  const confirm = readRecord(props, 'confirm')
  const confirmAct = confirm ? readString(confirm, 'act') : undefined
  const state = readEnum(props, 'state', ['ready', 'loading', 'error'] as const) ?? 'ready'
  const message = readText(props, 'message')
  const preview = readEnum(props, 'preview', ['side', 'below', 'none', 'aside'] as const) ?? 'side'
  const hasPreview = preview !== 'none' && node.children.length > 0
  const shown = window?.size ?? entries.filter((entry) => entry.type === 'item').length
  const total = readNumber(props, 'total')
  const noun = readString(props, 'noun')
  const count =
    total !== undefined && total !== shown
      ? `${COUNT_FORMAT.format(shown)} of ${COUNT_FORMAT.format(total)}`
      : noun
        ? `${COUNT_FORMAT.format(shown)} ${noun}`
        : undefined
  const searchField =
    query === null || search === 'none' ? null : (
      <TspPickerSearch
        query={query}
        cursor={readNumber(props, 'cursor')}
        placeholder={placeholder}
      />
    )

  const emptyText = readText(props, 'empty')
  const listArea =
    state === 'loading' ? (
      <div className="flex flex-1 items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {message.length > 0 ? (
          <TspRichText spans={message} />
        ) : (
          t('components.terminal-pane.tsp.picker.loading', 'Loading…')
        )}
      </div>
    ) : state === 'error' ? (
      <div
        role="alert"
        className="flex flex-1 items-center justify-center px-4 py-8 text-center text-sm text-destructive"
      >
        <TspRichText spans={message.length > 0 ? message : [{ t: 'Something went wrong' }]} />
      </div>
    ) : entries.length === 0 && !window ? (
      <div className="flex flex-1 items-center justify-center px-4 py-8 text-center text-sm text-muted-foreground">
        <TspRichText
          spans={emptyText.length > 0 ? emptyText : [{ t: `No ${noun ?? 'results'}` }]}
        />
      </div>
    ) : (
      <TspPickerList
        entries={entries}
        layout={layout}
        snug={readEnum(props, 'density', ['regular', 'snug'] as const) === 'snug'}
        columns={readTspPickerColumns(props)}
        selected={selected}
        current={new Set(readStringArray(props, 'current'))}
        window={window}
        onPress={onPress}
        onRange={onRange}
      />
    )

  return (
    <div className="@container flex h-full min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
        {icon ? (
          <TspNamedIcon name={icon} className="size-4 shrink-0 text-muted-foreground" />
        ) : null}
        {title ? (
          <div className="flex h-11 min-w-0 shrink-0 flex-col justify-center">
            <span className="truncate text-sm font-semibold">{title}</span>
            {subtitle.length > 0 ? (
              <TspRichText spans={subtitle} className="truncate text-xs text-muted-foreground" />
            ) : null}
          </div>
        ) : null}
        {search === 'head' || search === 'bar' || !title ? (
          searchField
        ) : (
          <span className="flex-1" />
        )}
        {count ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
        ) : null}
        <TspPickerHeadActions actions={headActions} send={send} />
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={t('components.terminal-pane.tsp.picker.close', 'Close')}
          className="-mr-1"
          onMouseDown={keepTerminalFocus}
          onClick={() => send('close')}
        >
          <X className="size-4" />
        </Button>
      </div>
      {tabs.length > 0 ? (
        <div className="shrink-0 border-b border-border px-2 py-1.5">
          <TspPickerTabs tabs={tabs} active={readString(props, 'tab')} act="tab" send={send} />
        </div>
      ) : null}
      <div className={cn('flex min-h-0 flex-1', preview === 'below' ? 'flex-col' : 'flex-row')}>
        {scopes.length > 0 ? (
          <TspPickerScopes
            scopes={scopes}
            active={readString(props, 'scope')}
            rail={readEnum(props, 'scopeStyle', ['column', 'rail'] as const) === 'rail'}
            send={send}
          />
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {search === 'list' && title && searchField ? (
            <div className="flex shrink-0 items-center border-b border-border px-3">
              {searchField}
            </div>
          ) : null}
          {listArea}
        </div>
        {hasPreview ? (
          <div
            className={cn(
              'scrollbar-sleek min-h-0 shrink-0 overflow-y-auto p-3 text-sm',
              preview === 'below'
                ? 'max-h-[40%] border-t border-border'
                : 'hidden w-72 flex-col gap-2 border-l border-border @3xl:flex'
            )}
          >
            <TspChildren node={node} />
          </div>
        ) : null}
      </div>
      {stripItems.length > 0 || level || confirm || barActions.length > 0 ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-2">
          {stripItems.length > 0 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {strip ? <TspRichText spans={readText(strip, 'label')} className="shrink-0" /> : null}
              <TspPickerTabs
                tabs={stripItems}
                active={strip ? readString(strip, 'selected') : undefined}
                act="strip"
                send={send}
              />
            </div>
          ) : null}
          {level ? <TspPickerLevel level={level} send={send} /> : null}
          {confirm ? (
            <div className="flex items-center gap-2 text-sm">
              <TspRichText spans={readText(confirm, 'text')} className="flex-1" />
              <Button
                size="xs"
                variant="ghost"
                onMouseDown={keepTerminalFocus}
                onClick={() => send('cancel')}
              >
                {t('components.terminal-pane.tsp.picker.cancel', 'Cancel')}
              </Button>
              <Button
                size="xs"
                onMouseDown={keepTerminalFocus}
                onClick={() => send(confirmAct ?? 'confirm')}
              >
                {readString(confirm, 'label') ??
                  t('components.terminal-pane.tsp.picker.confirm', 'Confirm')}
              </Button>
            </div>
          ) : null}
          {barActions.length > 0 ? <TspPickerActionBar actions={barActions} send={send} /> : null}
        </div>
      ) : null}
    </div>
  )
}

export function TspPickerElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const { document } = useTspRenderContext()
  const dispatch = useTspDispatch()
  // A picker straight under `layer` is its own modal sheet; inside an overlay it fills that sheet.
  if (node.parent === null || node.parent !== document.getRegionId('layer')) {
    return (
      <div
        data-tsp-id={node.id}
        data-tsp-kind="picker"
        className="flex h-full min-h-0 flex-1 flex-col"
      >
        <PickerBody node={node} />
      </div>
    )
  }
  const size = readEnum(node.props, 'size', ['md', 'lg', 'screen'] as const) ?? 'md'
  return (
    <TspLayerSheet
      nodeId={node.id}
      kind="picker"
      anchor={readPickerAnchor(node)}
      size={size === 'screen' ? 'full' : size}
      modal={readBoolean(node.props, 'modal') !== false}
      label={readString(node.props, 'title') ?? readString(node.props, 'aria')}
      onOutside={() => dispatch({ ev: 'action', id: node.id, act: 'close' })}
      className="h-[min(32rem,80%)]"
    >
      <PickerBody node={node} />
    </TspLayerSheet>
  )
}
