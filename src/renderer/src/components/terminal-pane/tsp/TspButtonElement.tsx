import { createContext, useContext } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readString,
  readStringArray
} from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { TspPickerKeys } from './TspPickerChrome'
import { keepTerminalFocus, readTspNodeAction, useTspRunAction } from './tsp-click-action'
import { tspBoxStyle } from './tsp-layout-styles'
import { TspNamedIcon } from './tsp-named-icon'
import { readTspDisabledReason } from './tsp-tool-props'

export type TspControlSize = 'sm' | 'md'
const SIZES = ['sm', 'md'] as const

/** A `buttons` group's `size`, winning over its children's own. */
const TspGroupSizeContext = createContext<TspControlSize | undefined>(undefined)

export function useTspControlSize(node: TspDocNode): TspControlSize {
  return useContext(TspGroupSizeContext) ?? readEnum(node.props, 'size', SIZES) ?? 'md'
}

const VARIANT = {
  default: 'outline',
  primary: 'default',
  quiet: 'ghost-muted',
  danger: 'destructive'
} as const

/** A push button: a click sends `actions.click` (else `click`); disabled or busy buttons send nothing. */
export function TspButtonElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const run = useTspRunAction(node)
  const size = useTspControlSize(node)
  const { props } = node
  const text = readString(props, 'text') ?? ''
  const icon = readString(props, 'icon')
  const keys = readStringArray(props, 'keys')
  const variant =
    readEnum(props, 'variant', ['default', 'primary', 'quiet', 'danger'] as const) ?? 'default'
  const on = readBoolean(props, 'on')
  const busy = readBoolean(props, 'busy') === true
  const disabledReason = readTspDisabledReason(props)
  const iconOnly = text.length === 0 && (icon !== undefined || busy)
  const buttonSize = iconOnly
    ? size === 'sm'
      ? 'icon-xs'
      : 'icon-toolbar'
    : size === 'sm'
      ? 'xs'
      : 'toolbar'
  const title = disabledReason || readString(props, 'title')
  return (
    <Button
      type="button"
      data-tsp-id={node.id}
      data-tsp-kind="button"
      variant={on && variant !== 'primary' ? 'secondary' : VARIANT[variant]}
      size={buttonSize}
      title={title}
      aria-label={readString(props, 'aria') ?? (iconOnly ? title : undefined)}
      aria-pressed={on}
      aria-busy={busy || undefined}
      disabled={disabledReason !== undefined}
      style={tspBoxStyle(props)}
      className={cn('w-fit', busy && 'pointer-events-none')}
      onMouseDown={keepTerminalFocus}
      onClick={() => run(readTspNodeAction(node, 'click') ?? 'click')}
    >
      {busy ? <LoadingSpinner /> : icon ? <TspNamedIcon name={icon} /> : null}
      {text ? <span className="truncate">{text}</span> : null}
      {keys.length > 0 ? <TspPickerKeys keys={keys} /> : null}
    </Button>
  )
}

/** `button` children as one control: joined, an action with its menu part (`split`), or a toolbar well. */
export function TspButtonsElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const variant =
    readEnum(node.props, 'variant', ['joined', 'split', 'toolbar'] as const) ?? 'joined'
  const size = readEnum(node.props, 'size', SIZES)
  const label = readString(node.props, 'label') ?? readString(node.props, 'aria')
  const children = (
    <TspGroupSizeContext value={size}>
      <TspChildren node={node} />
    </TspGroupSizeContext>
  )
  if (variant === 'toolbar') {
    return (
      <div
        role="toolbar"
        aria-label={label}
        data-tsp-id={node.id}
        data-tsp-kind="buttons"
        style={tspBoxStyle(node.props)}
        className="flex w-fit items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
      >
        {children}
      </div>
    )
  }
  return (
    <ButtonGroup
      aria-label={label}
      data-tsp-id={node.id}
      data-tsp-kind="buttons"
      data-tsp-variant={variant}
      style={tspBoxStyle(node.props)}
    >
      {children}
    </ButtonGroup>
  )
}
