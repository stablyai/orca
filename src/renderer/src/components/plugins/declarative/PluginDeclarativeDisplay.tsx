import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PluginDeclarativeProps,
  PluginDeclarativeTone
} from '../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import type { PluginLinkClick } from '../../../../../shared/plugins/view/plugin-view-protocol'

/** Badge tone: success and warning have no badge colour, so they carry a status dot. */
export function PluginDeclarativeBadge({
  tone,
  children
}: {
  tone: PluginDeclarativeTone | undefined
  children: React.ReactNode
}): React.JSX.Element {
  switch (tone) {
    case 'accent':
      return <Badge variant="default">{children}</Badge>
    case 'danger':
      return <Badge variant="destructive">{children}</Badge>
    case 'success':
      return (
        <Badge variant="outline">
          <span aria-hidden className="bg-status-success size-1.5 rounded-full" />
          {children}
        </Badge>
      )
    case 'warning':
      return (
        <Badge variant="outline">
          <span aria-hidden className="bg-status-warning size-1.5 rounded-full" />
          {children}
        </Badge>
      )
    case 'neutral':
    case undefined:
      return <Badge variant="secondary">{children}</Badge>
  }
}

export function PluginDeclarativeProgress({
  props
}: {
  props: PluginDeclarativeProps<'Progress'>
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {props.labelHidden ? null : (
        <span className="text-muted-foreground text-xs">{props.label}</span>
      )}
      <Progress value={props.value ?? null} aria-label={props.label} />
    </div>
  )
}

export function PluginDeclarativeSpinner({
  props
}: {
  props: PluginDeclarativeProps<'Spinner'>
}): React.JSX.Element {
  return (
    <span
      role="status"
      aria-label={props.labelHidden ? props.label : undefined}
      className="text-muted-foreground inline-flex items-center gap-2 text-sm"
    >
      <LoadingSpinner className="size-4" />
      {props.labelHidden ? null : <span>{props.label}</span>}
    </span>
  )
}

/**
 * Link without a real href: every open goes through the host's checked path (no middle-click,
 * drag or context-menu "open link" that bypasses it).
 */
export function PluginDeclarativeLink({
  props,
  trackRef,
  onOpen,
  onPress,
  children
}: {
  props: PluginDeclarativeProps<'Link'>
  trackRef: ((element: Element | null) => void) | undefined
  onOpen: ((href: string, click: PluginLinkClick) => void) | undefined
  onPress: ((grantsGesture: boolean) => void) | undefined
  children: React.ReactNode
}): React.JSX.Element {
  const { href } = props
  return (
    <button
      ref={trackRef}
      type="button"
      role="link"
      className="text-primary focus-visible:ring-ring/50 cursor-pointer underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:outline-none"
      onClick={(event) => {
        if (href) {
          onOpen?.(href, event)
        }
        // The href open already used the press; onPress must not grant a second gesture.
        onPress?.(!href)
      }}
    >
      {children}
    </button>
  )
}

/** Keep rejected props distinct from components this Orca does not know. */
export function PluginDeclarativeUnsupported({
  name,
  reason
}: {
  name: string
  reason?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-border text-muted-foreground rounded-md border border-dashed px-2 py-1.5 text-xs">
      {reason === undefined
        ? t(
            'auto.components.plugins.declarative.PluginDeclarativeView.unsupported',
            '{{value0}} is not available in this version of Orca',
            { value0: name }
          )
        : t(
            'auto.components.plugins.declarative.PluginDeclarativeView.invalidProps',
            '{{value0}} could not be drawn: {{value1}}',
            { value0: name, value1: reason }
          )}
    </div>
  )
}
