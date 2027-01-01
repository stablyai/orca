import { View, type ViewStyle } from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors, useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  lensBarStylesSheet,
  splitBarStyle,
  type LensBarProps,
  type LensLook
} from './lens-bar-shared'
import { useLens } from './use-lens.web'

const LIT_DARK = '#3a3a3b'
const IN_LENS: LensLook = { inLens: true, lifted: true }

/**
 * A row of choices with a pill under the picked one. Touched or passing by, the pill lifts into a
 * lens: the bar swells, and the items under it are drawn again larger and bent at the rim. The lens
 * bends only the bar's own items, which every browser can do; none lets iOS bend the page behind.
 */
export function LensBar(props: LensBarProps) {
  const shared = useThemedStyles(lensBarStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const scheme = useMobileColorScheme()
  const { bleed = 0, padding, ground = colors.groupedPage } = props
  const lens = useLens({
    selected: props.selected,
    bleed,
    padding,
    disabled: props.disabled === true,
    chases: props.chases === true,
    onPick: props.onPick
  })
  const { paint, layout } = splitBarStyle(props.style)
  // Opaque, so the bend mixes colours and never see-through edges.
  const lit = scheme === 'dark' ? (props.litDark ?? LIT_DARK) : '#ffffff'
  const inset = { left: padding, top: padding, bottom: padding }
  return (
    <View
      ref={(node: unknown) => {
        lens.refs.bar(node)
        props.barRef?.(node)
      }}
      style={layout}
      onLayout={props.onLayout}
      accessibilityRole={props.accessibilityRole}
      accessibilityLabel={props.accessibilityLabel}
    >
      {/* Only this swells: scaled, the names and icons over it would go soft. */}
      <View ref={lens.refs.ground} pointerEvents="none" style={[styles.ground, paint]}>
        <View ref={lens.refs.veil} style={styles.veil} />
        <View ref={lens.refs.pill} style={[shared.pill, inset]} />
      </View>
      <View ref={lens.refs.row} style={[shared.row, { paddingHorizontal: bleed }]}>
        {props.children({ inLens: false, lifted: lens.lifted })}
      </View>
      <View ref={lens.refs.lens} pointerEvents="none" aria-hidden style={styles.lens}>
        <View ref={lens.refs.bend} style={[styles.bend, { backgroundColor: lit }]}>
          {/* WebKit fits the bend to what is drawn around the lens, so past the bar's ends too it needs something. */}
          <View
            ref={lens.refs.copy}
            style={[
              styles.copy,
              { paddingHorizontal: bleed + padding, boxShadow: `0 0 0 120px ${lit}` }
            ]}
          >
            {props.children(IN_LENS)}
          </View>
        </View>
        {/* The middle, which the bend leaves alone, once more without it: a filter roughens what it redraws. */}
        <View ref={lens.refs.still} style={styles.still}>
          <View ref={lens.refs.sharp} style={[styles.copy, { paddingHorizontal: bleed + padding }]}>
            {props.children(IN_LENS)}
          </View>
        </View>
        {/* The bar's outline, over the bend so it stays crisp; past it shows what the bar floats on. */}
        <View
          ref={lens.refs.base}
          style={[styles.base, { boxShadow: `${styles.edge.boxShadow}, 0 0 0 80px ${ground}` }]}
        />
        <View style={styles.rim} />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((_colors, scheme) => {
  const dark = scheme === 'dark'
  const topLeft = { position: 'absolute', left: 0, top: 0 } as const
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes visibility and transformOrigin through as CSS.
  const hidden = { visibility: 'hidden', transformOrigin: '50% 50%' } as ViewStyle
  return {
    ground: { ...topLeft, right: 0, bottom: 0 },
    still: { ...topLeft, overflow: 'hidden' },
    // A lifted bar brightens under the lens.
    veil: {
      ...topLeft,
      right: 0,
      bottom: 0,
      borderRadius: 999,
      opacity: 0,
      backgroundColor: dark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(255, 255, 255, 0.85)'
    },
    lens: { ...topLeft, ...hidden, overflow: 'hidden' },
    bend: topLeft,
    base: { ...topLeft, borderRadius: 999 },
    edge: {
      boxShadow: dark
        ? 'inset 0 0 0 0.5px rgba(255, 255, 255, 0.22)'
        : 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.1)'
    },
    copy: { ...topLeft, flexDirection: 'row' },
    rim: {
      ...topLeft,
      right: 0,
      bottom: 0,
      borderRadius: 999,
      boxShadow: dark
        ? 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.85), inset 0 0 0 1px rgba(255, 255, 255, 0.16), inset 2px 1px 3px rgba(255, 110, 60, 0.16), inset -2px -1px 3px rgba(60, 130, 255, 0.24)'
        : 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.3), inset 2px 1px 4px rgba(255, 150, 60, 0.18), inset -2px -1px 4px rgba(40, 160, 255, 0.22), inset 0 4px 8px rgba(0, 0, 0, 0.09)'
    }
  }
})
