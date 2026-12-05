// One card component by id, drawn with Orca's own primitives. Containers lay out their children;
// a child still streaming in shows a placeholder.

import { createElement } from 'react'
import { cn } from '@/lib/class-names'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import {
  orcaUiAccessibility,
  orcaUiChildren,
  orcaUiIsRow,
  orcaUiTabs
} from '../../../../../../shared/native-chat/cards/orca-ui-component-view'
import type { OrcaUiScope } from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import { useNativeChatCardRender, type NativeChatCardNodeProps } from './native-chat-cards-context'
import { NATIVE_CHAT_CARD_DISPLAY } from './native-chat-card-display'
import { NATIVE_CHAT_CARD_CONTROLS } from './native-chat-card-controls'
import { NativeChatCardChart } from './NativeChatCardChart'

const MAX_DEPTH = 24
const NO_ANCESTORS: ReadonlySet<string> = new Set()
const LEAVES: Record<string, (props: NativeChatCardNodeProps) => React.JSX.Element | null> = {
  ...NATIVE_CHAT_CARD_DISPLAY,
  ...NATIVE_CHAT_CARD_CONTROLS,
  Chart: NativeChatCardChart
}
// These put their accessible name on their own control.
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

type Props = {
  component: OrcaUiComponent
  scope: OrcaUiScope
  depth: number
  /** The ids above: a component that contains itself stops there, not at the depth cap. */
  ancestors: ReadonlySet<string>
}

function Children({ component, scope, depth, ancestors }: Props): React.JSX.Element {
  const row = orcaUiIsRow(component)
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
        component.component === 'List' && row && 'flex-nowrap overflow-x-auto scrollbar-sleek'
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

function CardTabs({ component, scope, depth, ancestors }: Props): React.JSX.Element {
  const tabs = orcaUiTabs(component, scope)
  return (
    <Tabs defaultValue="0" className="min-w-0">
      <TabsList>
        {tabs.map((tab, index) => (
          <TabsTrigger key={tab.child} value={String(index)}>
            {tab.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab, index) => (
        <TabsContent key={tab.child} value={String(index)} className="mt-2">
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

function Content(node: Props): React.JSX.Element | null {
  const { component, scope, depth, ancestors } = node
  switch (component.component) {
    case 'Row':
    case 'Column':
    case 'List':
      return <Children {...node} />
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
      return <CardTabs {...node} />
    case 'Divider':
      return (
        <Separator
          orientation={component.axis === 'vertical' ? 'vertical' : 'horizontal'}
          className={component.axis === 'vertical' ? 'self-stretch' : 'my-1'}
        />
      )
    default: {
      const leaf = Object.hasOwn(LEAVES, component.component) ? LEAVES[component.component] : null
      return leaf ? createElement(leaf, { component, scope }) : null
    }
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
  const content = (
    <Content
      component={component}
      scope={scope}
      depth={depth}
      ancestors={new Set(ancestors).add(id)}
    />
  )
  // Containers and labelled components get a wrapper carrying their accessible name; others draw bare.
  const a11y = orcaUiAccessibility(component, scope)
  if (!a11y) {
    return content
  }
  const named = a11y.label !== undefined && !NAMED_CONTROLS.has(component.component)
  return (
    <div
      className="min-w-0"
      style={a11y.weight === null ? undefined : { flexGrow: a11y.weight, flexBasis: 0 }}
      aria-label={named ? a11y.label : undefined}
      aria-description={named ? a11y.description : undefined}
      aria-hidden={a11y.hidden || undefined}
      aria-live={a11y.live}
      role={named ? 'group' : undefined}
    >
      {content}
    </div>
  )
}
