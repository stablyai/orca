import { useCallback, useRef } from 'react'
import { ChevronDown, MoreHorizontal } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readString,
  readStringArray
} from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTspControlSize } from './TspButtonElement'
import { keepTerminalFocus } from './tsp-click-action'
import { tspKeyCaps, tspKeyLabel } from './tsp-key-labels'
import { tspBoxStyle } from './tsp-layout-styles'
import { TspNamedIcon } from './tsp-named-icon'
import { useTspDispatch } from './tsp-render-context'
import { readTspDisabledReason } from './tsp-tool-props'
import { useTspLocalOverride } from './use-tsp-local-override'
import { useTranslate } from '@/i18n/use-translate'

type MenuSend = (act: string, checked?: boolean) => void

const TRIGGER_VARIANT = { default: 'outline', quiet: 'ghost-muted', primary: 'default' } as const

function rowKeys(entry: Readonly<Record<string, unknown>>): string {
  const keys = typeof entry.keys === 'string' ? [entry.keys] : readStringArray(entry, 'keys')
  return tspKeyCaps(keys)
    .map((key) => tspKeyLabel(key))
    .join(' ')
}

function MenuRow({
  entry,
  send
}: {
  entry: Readonly<Record<string, unknown>>
  send: MenuSend
}): React.JSX.Element | null {
  const id = readString(entry, 'id')
  if (!id) {
    return null
  }
  const label = readString(entry, 'label') ?? id
  const icon = readString(entry, 'icon')
  const detail = readString(entry, 'detail')
  const disabledReason = readTspDisabledReason(entry)
  const keys = rowKeys(entry)
  const sub = readArray(entry, 'items')
  const body = (
    <>
      {icon ? <TspNamedIcon name={icon} /> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      {keys ? <DropdownMenuShortcut>{keys}</DropdownMenuShortcut> : null}
    </>
  )
  if (sub.length > 0) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabledReason !== undefined}>
          {body}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <MenuEntries items={sub} send={send} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  }
  const checked = readBoolean(entry, 'checked')
  const radio = readString(entry, 'radio')
  if (checked !== undefined || radio !== undefined) {
    return (
      <DropdownMenuCheckboxItem
        checked={checked === true}
        disabled={disabledReason !== undefined}
        title={disabledReason || undefined}
        // A radio row only ever turns on; a check row flips.
        onSelect={() => send(id, radio !== undefined ? true : checked !== true)}
      >
        {body}
      </DropdownMenuCheckboxItem>
    )
  }
  return (
    <DropdownMenuItem
      variant={readBoolean(entry, 'danger') === true ? 'destructive' : 'default'}
      disabled={disabledReason !== undefined}
      title={disabledReason || undefined}
      onSelect={() => send(id)}
    >
      {body}
    </DropdownMenuItem>
  )
}

function MenuEntries({
  items,
  send
}: {
  items: readonly unknown[]
  send: MenuSend
}): React.JSX.Element {
  const rows: React.JSX.Element[] = []
  // Separators and headers have no id: they are keyed by how many came before them.
  let unnamed = 0
  for (const entry of items) {
    if (entry === '-') {
      rows.push(<DropdownMenuSeparator key={`-${unnamed++}`} />)
    } else if (typeof entry === 'string') {
      rows.push(<MenuRow key={entry} entry={{ id: entry }} send={send} />)
    } else if (isTspRecord(entry)) {
      const header = readString(entry, 'header')
      const id = readString(entry, 'id')
      if (header !== undefined) {
        rows.push(<DropdownMenuLabel key={`h${unnamed++}`}>{header}</DropdownMenuLabel>)
      } else if (id) {
        rows.push(<MenuRow key={id} entry={entry} send={send} />)
      }
    }
  }
  return <>{rows}</>
}

/** A button opening a dropdown of commands; opening and closing send `toggle`, a row sends `action`. */
export function TspMenuElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const dispatch = useTspDispatch()
  const size = useTspControlSize(node)
  const { props } = node
  const text = readString(props, 'text')
  const icon = readString(props, 'icon')
  const trigger = readEnum(props, 'trigger', ['default', 'quiet', 'primary'] as const) ?? 'default'
  const disabledReason = readTspDisabledReason(props)
  const programOpen = readBoolean(props, 'open') === true
  // The user's open/close holds until the program sends a different `open`.
  const [open, setOpen] = useTspLocalOverride(programOpen)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const onOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next)
      dispatch({ ev: 'toggle', id: node.id, open: next })
    },
    [dispatch, node.id, setOpen]
  )
  const send = useCallback<MenuSend>(
    (act, checked) => {
      const split = act.indexOf('=')
      const base = split > 0 ? { act: act.slice(0, split), value: act.slice(split + 1) } : { act }
      dispatch(
        checked === undefined
          ? { ev: 'action', id: node.id, ...base }
          : { ev: 'action', id: node.id, ...base, checked }
      )
    },
    [dispatch, node.id]
  )
  const iconOnly = !text
  const title = disabledReason || readString(props, 'title')
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild disabled={disabledReason !== undefined}>
        <Button
          type="button"
          data-tsp-id={node.id}
          data-tsp-kind="menu"
          variant={TRIGGER_VARIANT[trigger]}
          size={
            iconOnly
              ? size === 'sm'
                ? 'icon-xs'
                : 'icon-toolbar'
              : size === 'sm'
                ? 'xs'
                : 'toolbar'
          }
          title={title}
          aria-label={
            readString(props, 'aria') ??
            (iconOnly ? (title ?? t('components.terminal-pane.tsp.menu.more', 'More')) : undefined)
          }
          style={tspBoxStyle(props)}
          className="w-fit"
          onMouseDown={keepTerminalFocus}
        >
          {icon ? <TspNamedIcon name={icon} /> : iconOnly ? <MoreHorizontal /> : null}
          {text ? <span className="truncate">{text}</span> : null}
          {readBoolean(props, 'caret') === true ? <ChevronDown /> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={readEnum(props, 'align', ['start', 'end'] as const) ?? 'start'}
        density={
          readEnum(props, 'variant', ['default', 'dense'] as const) === 'dense'
            ? 'compact'
            : 'default'
        }
        // Opening leaves keys in the terminal; once the pointer highlights a row the menu takes them (arrows, Enter, Escape) until it closes and focus returns.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          // Runs on every open, the program's `open` included: remember where keys went before.
          restoreFocus.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus.current?.focus()
        }}
      >
        <MenuEntries items={readArray(props, 'items')} send={send} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
