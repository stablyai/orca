// One card component by id, drawn with Orca's own primitives. Containers lay out their children;
// a child still streaming in shows a placeholder.

import { cn } from '@/lib/class-names'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import { orcaUiChildren } from '../../../../../../shared/native-chat/cards/orca-ui-children'
import {
  resolveOrcaUiBoolean,
  resolveOrcaUiString,
  type OrcaUiScope
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import { useNativeChatCardRender } from './native-chat-card-render-context'
import {
  NativeChatCardIcon,
  NativeChatCardImage,
  NativeChatCardKeyValue,
  NativeChatCardMetric,
  NativeChatCardTable,
  NativeChatCardText
} from './native-chat-card-display'
import {
  NativeChatCardButton,
  NativeChatCardCheckBox,
  NativeChatCardChoicePicker,
  NativeChatCardDateTime,
  NativeChatCardSlider,
  NativeChatCardTextField
} from './native-chat-card-controls'
import { NativeChatCardChart } from './NativeChatCardChart'

const MAX_DEPTH = 24
const NO_ANCESTORS: ReadonlySet<string> = new Set()
// These put their accessible name on their own control (see orcaUiAccessibleLabel).
const NAMED_CONTROLS = new Set([
  'Button',
  'TextField',
  'CheckBox',
  'ChoicePicker',
  'Slider',
  'DateTimeInput',
  'Image'
])

const JUSTIFY: Record<string, string> = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  spaceBetween: 'justify-between',
  spaceAround: 'justify-around',
  spaceEvenly: 'justify-evenly',
  stretch: 'justify-stretch'
}
const ALIGN: Record<string, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch'
}

function Placeholder(): React.JSX.Element {
  return <div aria-hidden className="h-5 w-full min-w-16 animate-pulse rounded-md bg-muted" />
}

function Children({
  component,
  scope,
  depth,
  ancestors,
  className
}: {
  component: OrcaUiComponent
  scope: OrcaUiScope
  depth: number
  ancestors: ReadonlySet<string>
  className: string
}): React.JSX.Element {
  const row =
    component.component === 'Row' ||
    (component.component === 'List' && component.direction === 'horizontal')
  return (
    <div
      className={cn(
        'flex min-w-0 gap-2',
        row ? 'flex-row flex-wrap' : 'flex-col',
        typeof component.justify === 'string' ? JUSTIFY[component.justify] : undefined,
        typeof component.align === 'string'
          ? ALIGN[component.align]
          : row
            ? 'items-center'
            : undefined,
        className
      )}
    >
      {orcaUiChildren(component.children, scope).map((child) => (
        <NativeChatCardNode
          key={child.key}
          id={child.id}
          scope={child.scope}
          depth={depth + 1}
          ancestors={ancestors}
        />
      ))}
    </div>
  )
}

function CardTabs({
  component,
  scope,
  depth,
  ancestors
}: {
  component: OrcaUiComponent
  scope: OrcaUiScope
  depth: number
  ancestors: ReadonlySet<string>
}): React.JSX.Element {
  const tabs = (Array.isArray(component.tabs) ? component.tabs : []).flatMap((tab, index) =>
    typeof tab === 'object' &&
    tab !== null &&
    typeof (tab as { child?: unknown }).child === 'string'
      ? [
          {
            key: String(index),
            title: resolveOrcaUiString((tab as { title?: unknown }).title, scope),
            child: (tab as { child: string }).child
          }
        ]
      : []
  )
  return (
    <Tabs defaultValue="0" className="min-w-0">
      <TabsList>
        {tabs.map((tab) => (
          <TabsTrigger key={tab.key} value={tab.key}>
            {tab.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.key} value={tab.key} className="pt-2">
          <NativeChatCardNode
            id={tab.child}
            scope={scope}
            depth={depth + 1}
            ancestors={ancestors}
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}

function Content({
  component,
  scope,
  depth,
  ancestors
}: {
  component: OrcaUiComponent
  scope: OrcaUiScope
  depth: number
  ancestors: ReadonlySet<string>
}): React.JSX.Element | null {
  const props = { component, scope }
  switch (component.component) {
    case 'Row':
    case 'Column':
    case 'List':
      return (
        <Children
          component={component}
          scope={scope}
          depth={depth}
          ancestors={ancestors}
          className={
            component.component === 'List' && component.direction === 'horizontal'
              ? 'flex-nowrap overflow-x-auto scrollbar-sleek'
              : ''
          }
        />
      )
    case 'Card':
      return (
        <div
          className={cn(
            'min-w-0 rounded-xl border border-border p-3',
            depth === 0 ? 'bg-card text-card-foreground shadow-xs' : 'bg-transparent'
          )}
        >
          {typeof component.child === 'string' ? (
            <NativeChatCardNode
              id={component.child}
              scope={scope}
              depth={depth + 1}
              ancestors={ancestors}
            />
          ) : null}
        </div>
      )
    case 'Tabs':
      return <CardTabs component={component} scope={scope} depth={depth} ancestors={ancestors} />
    case 'Divider':
      return (
        <Separator
          orientation={component.axis === 'vertical' ? 'vertical' : 'horizontal'}
          className={component.axis === 'vertical' ? 'self-stretch' : 'my-1'}
        />
      )
    case 'Text':
      return <NativeChatCardText {...props} />
    case 'Icon':
      return <NativeChatCardIcon {...props} />
    case 'Image':
      return <NativeChatCardImage {...props} />
    case 'Button':
      return <NativeChatCardButton {...props} />
    case 'TextField':
      return <NativeChatCardTextField {...props} />
    case 'CheckBox':
      return <NativeChatCardCheckBox {...props} />
    case 'ChoicePicker':
      return <NativeChatCardChoicePicker {...props} />
    case 'Slider':
      return <NativeChatCardSlider {...props} />
    case 'DateTimeInput':
      return <NativeChatCardDateTime {...props} />
    case 'Chart':
      return <NativeChatCardChart {...props} />
    case 'Metric':
      return <NativeChatCardMetric {...props} />
    case 'KeyValue':
      return <NativeChatCardKeyValue {...props} />
    case 'Table':
      return <NativeChatCardTable {...props} />
    default:
      return null
  }
}

/** Draws component `id`. Depth-bounded, so a cycle the agent wrote can't recurse forever. */
export function NativeChatCardNode({
  id,
  scope,
  depth = 0,
  ancestors = NO_ANCESTORS
}: {
  id: string
  scope: OrcaUiScope
  depth?: number
  /** The ids above this one: a component that contains itself stops there, not at the depth cap. */
  ancestors?: ReadonlySet<string>
}): React.JSX.Element | null {
  const render = useNativeChatCardRender()
  const component = render.components.get(id)
  if (!component) {
    return render.streaming ? <Placeholder /> : null
  }
  if (depth > MAX_DEPTH || ancestors.has(id)) {
    return null
  }
  const accessibility = component['@accessibility'] as
    | { label?: unknown; description?: unknown; hidden?: unknown; live?: unknown }
    | undefined
  const weight =
    typeof component.weight === 'number' && component.weight > 0 ? component.weight : null
  const content = (
    <Content
      component={component}
      scope={scope}
      depth={depth}
      ancestors={new Set(ancestors).add(id)}
    />
  )
  const hidden =
    accessibility?.hidden !== undefined && resolveOrcaUiBoolean(accessibility.hidden, scope)
  // Containers and labelled components get a wrapper carrying their accessible name; others draw bare.
  if (!accessibility && weight === null) {
    return content
  }
  const live = accessibility?.live
  const named = accessibility?.label !== undefined && !NAMED_CONTROLS.has(component.component)
  return (
    <div
      className="min-w-0"
      style={weight === null ? undefined : { flexGrow: weight, flexBasis: 0 }}
      aria-label={named ? resolveOrcaUiString(accessibility?.label, scope) : undefined}
      aria-description={
        named && accessibility?.description !== undefined
          ? resolveOrcaUiString(accessibility.description, scope)
          : undefined
      }
      aria-hidden={hidden || undefined}
      aria-live={live === 'polite' || live === 'assertive' ? live : undefined}
      role={named ? 'group' : undefined}
    >
      {content}
    </div>
  )
}
