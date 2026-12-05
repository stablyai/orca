// One card component by id, drawn with React Native components; containers lay out their children
// and a child still streaming in shows a placeholder.

import { createElement, useState } from 'react'
import { Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import {
  orcaUiAccessibility,
  orcaUiChildren,
  orcaUiIsRow,
  orcaUiTabs
} from '../../../../../src/shared/native-chat/cards/orca-ui-component-view'
import type { OrcaUiScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { useThemedStyles } from '../../../theme/themed-styles'
import {
  useMobileNativeChatCardRender,
  type MobileNativeChatCardNodeProps
} from './mobile-native-chat-cards-context'
import { cardStyles } from './mobile-native-chat-card-styles'
import { MOBILE_NATIVE_CHAT_CARD_DISPLAY } from './mobile-native-chat-card-display'
import { MOBILE_NATIVE_CHAT_CARD_CONTROLS } from './mobile-native-chat-card-controls'
import { MobileNativeChatCardChart } from './MobileNativeChatCardChart'

const MAX_DEPTH = 24
const NO_ANCESTORS: ReadonlySet<string> = new Set()
const LEAVES: Record<string, (props: MobileNativeChatCardNodeProps) => React.JSX.Element | null> = {
  ...MOBILE_NATIVE_CHAT_CARD_DISPLAY,
  ...MOBILE_NATIVE_CHAT_CARD_CONTROLS,
  Chart: MobileNativeChatCardChart
}

const JUSTIFY: Record<string, ViewStyle['justifyContent']> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  spaceBetween: 'space-between',
  spaceAround: 'space-around',
  spaceEvenly: 'space-evenly',
  stretch: 'flex-start'
}
const ALIGN: Record<string, ViewStyle['alignItems']> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch'
}

type Props = {
  component: OrcaUiComponent
  scope: OrcaUiScope
  depth: number
  /** The ids above: a component that contains itself stops there, not at the depth cap. */
  ancestors: ReadonlySet<string>
}

function Children({ component, scope, depth, ancestors }: Props): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const horizontal = orcaUiIsRow(component)
  const layout: ViewStyle = {
    ...(typeof component.justify === 'string'
      ? { justifyContent: JUSTIFY[component.justify] }
      : {}),
    ...(typeof component.align === 'string' ? { alignItems: ALIGN[component.align] } : {})
  }
  const children = orcaUiChildren(component.children, scope).map((child) => (
    <MobileNativeChatCardNode
      key={child.key}
      id={child.id}
      scope={child.scope}
      depth={depth + 1}
      ancestors={ancestors}
    />
  ))
  if (component.component === 'List' && horizontal) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.row, { flexWrap: 'nowrap' }, layout]}
      >
        {children}
      </ScrollView>
    )
  }
  return <View style={[horizontal ? styles.row : styles.column, layout]}>{children}</View>
}

function Tabs({ component, scope, depth, ancestors }: Props): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const [active, setActive] = useState(0)
  const tabs = orcaUiTabs(component, scope)
  const shown = tabs[Math.min(active, tabs.length - 1)]
  return (
    <View style={styles.column}>
      <View style={styles.row} accessibilityRole="tablist">
        {tabs.map((tab, index) => (
          <Pressable
            key={tab.child}
            accessibilityRole="tab"
            accessibilityState={{ selected: index === active }}
            onPress={() => setActive(index)}
            style={[styles.chip, index === active && styles.chipOn]}
          >
            <Text style={styles.chipText}>{tab.title}</Text>
          </Pressable>
        ))}
      </View>
      {shown ? (
        <MobileNativeChatCardNode
          id={shown.child}
          scope={scope}
          depth={depth + 1}
          ancestors={ancestors}
        />
      ) : null}
    </View>
  )
}

function Content(props: Props): React.JSX.Element | null {
  const styles = useThemedStyles(cardStyles)
  const { component, scope, depth, ancestors } = props
  switch (component.component) {
    case 'Row':
    case 'Column':
    case 'List':
      return <Children {...props} />
    case 'Card':
      return (
        <View style={depth === 0 ? styles.card : styles.nestedCard}>
          {typeof component.child === 'string' ? (
            <MobileNativeChatCardNode
              id={component.child}
              scope={scope}
              depth={depth + 1}
              ancestors={ancestors}
            />
          ) : null}
        </View>
      )
    case 'Tabs':
      return <Tabs {...props} />
    case 'Divider':
      return (
        <View style={component.axis === 'vertical' ? styles.dividerVertical : styles.divider} />
      )
    default: {
      const leaf = Object.hasOwn(LEAVES, component.component) ? LEAVES[component.component] : null
      return leaf ? createElement(leaf, { component, scope }) : null
    }
  }
}

export function MobileNativeChatCardNode({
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
  const styles = useThemedStyles(cardStyles)
  const render = useMobileNativeChatCardRender()
  const component = render.components.get(id)
  if (!component) {
    return render.streaming ? <View style={styles.placeholder} /> : null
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
  const a11y = orcaUiAccessibility(component, scope)
  if (!a11y) {
    return content
  }
  return (
    <View
      style={a11y.weight === null ? undefined : { flexGrow: a11y.weight, flexBasis: 0 }}
      accessibilityLabel={a11y.label}
      accessibilityHint={a11y.description}
      accessibilityElementsHidden={a11y.hidden || undefined}
      importantForAccessibility={a11y.hidden ? 'no-hide-descendants' : undefined}
      accessibilityLiveRegion={a11y.live}
    >
      {content}
    </View>
  )
}
