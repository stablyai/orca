// One card component by id, drawn with React Native components; containers lay out their children
// and a child still streaming in shows a placeholder.

import { useState } from 'react'
import { Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import { orcaUiChildren } from '../../../../../src/shared/native-chat/cards/orca-ui-children'
import { isOrcaUiObject } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import {
  resolveOrcaUiBoolean,
  resolveOrcaUiString,
  type OrcaUiScope
} from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileNativeChatCardRender } from './mobile-native-chat-card-render'
import { cardStyles } from './mobile-native-chat-card-styles'
import {
  MobileNativeChatCardIcon,
  MobileNativeChatCardImage,
  MobileNativeChatCardKeyValue,
  MobileNativeChatCardMetric,
  MobileNativeChatCardTable,
  MobileNativeChatCardText
} from './mobile-native-chat-card-display'
import {
  MobileNativeChatCardButton,
  MobileNativeChatCardCheckBox,
  MobileNativeChatCardChoicePicker,
  MobileNativeChatCardDateTime,
  MobileNativeChatCardSlider,
  MobileNativeChatCardTextField
} from './mobile-native-chat-card-controls'
import { MobileNativeChatCardChart } from './MobileNativeChatCardChart'

const MAX_DEPTH = 24
const NO_ANCESTORS: ReadonlySet<string> = new Set()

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
  const horizontal =
    component.component === 'Row' ||
    (component.component === 'List' && component.direction === 'horizontal')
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
  const tabs = (Array.isArray(component.tabs) ? component.tabs : []).flatMap((tab) =>
    isOrcaUiObject(tab) && typeof tab.child === 'string'
      ? [{ title: resolveOrcaUiString(tab.title, scope), child: tab.child }]
      : []
  )
  const shown = tabs[Math.min(active, tabs.length - 1)]
  return (
    <View style={styles.column}>
      <View style={styles.row} accessibilityRole="tablist">
        {tabs.map((tab, index) => (
          <Pressable
            key={index}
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
  const leaf = { component, scope }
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
    case 'Text':
      return <MobileNativeChatCardText {...leaf} />
    case 'Icon':
      return <MobileNativeChatCardIcon {...leaf} />
    case 'Image':
      return <MobileNativeChatCardImage {...leaf} />
    case 'Button':
      return <MobileNativeChatCardButton {...leaf} />
    case 'TextField':
      return <MobileNativeChatCardTextField {...leaf} />
    case 'CheckBox':
      return <MobileNativeChatCardCheckBox {...leaf} />
    case 'ChoicePicker':
      return <MobileNativeChatCardChoicePicker {...leaf} />
    case 'Slider':
      return <MobileNativeChatCardSlider {...leaf} />
    case 'DateTimeInput':
      return <MobileNativeChatCardDateTime {...leaf} />
    case 'Chart':
      return <MobileNativeChatCardChart {...leaf} />
    case 'Metric':
      return <MobileNativeChatCardMetric {...leaf} />
    case 'KeyValue':
      return <MobileNativeChatCardKeyValue {...leaf} />
    case 'Table':
      return <MobileNativeChatCardTable {...leaf} />
    default:
      return null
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
  const accessibility = isOrcaUiObject(component['@accessibility'])
    ? component['@accessibility']
    : null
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
  if (!accessibility && weight === null) {
    return content
  }
  const hidden =
    accessibility?.hidden !== undefined && resolveOrcaUiBoolean(accessibility.hidden, scope)
  const live = accessibility?.live
  return (
    <View
      style={weight === null ? undefined : { flexGrow: weight, flexBasis: 0 }}
      accessibilityLabel={
        accessibility?.label === undefined
          ? undefined
          : resolveOrcaUiString(accessibility.label, scope)
      }
      accessibilityHint={
        accessibility?.description === undefined
          ? undefined
          : resolveOrcaUiString(accessibility.description, scope)
      }
      accessibilityElementsHidden={hidden || undefined}
      importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
      accessibilityLiveRegion={live === 'polite' || live === 'assertive' ? live : undefined}
    >
      {content}
    </View>
  )
}
