import { vi } from 'vitest'

// Native SVG's generated components import Flow-only native subpaths outside the RN host mocks.
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Svg: 'Svg',
  Circle: 'Circle',
  Defs: 'Defs',
  Ellipse: 'Ellipse',
  G: 'G',
  LinearGradient: 'LinearGradient',
  Path: 'Path',
  Rect: 'Rect',
  Stop: 'Stop'
}))

// The reserved-regions module is iOS-only native code; tests run as a platform without it.
vi.mock('./modules/orca-reserved-regions/src', () => ({ OrcaReservedRegions: null }))

// The vendored A2UI catalog's component peers stay inert under vitest; passthrough hosts, no runtime.
vi.mock('uniwind', () => ({
  useCSSVariable: (keys: readonly string[]) => keys.map(() => '#ffffff')
}))
vi.mock('expo-symbols', () => ({ SymbolView: 'SymbolView' }))
vi.mock('expo-image', () => ({ Image: 'Image' }))
vi.mock('@expo/ui/swift-ui', () => ({
  BottomSheet: 'BottomSheet',
  Divider: 'Divider',
  Group: 'Group',
  Host: 'Host',
  RNHostView: 'RNHostView'
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  foregroundStyle: () => ({}),
  font: () => ({}),
  lineLimit: () => ({}),
  padding: () => ({}),
  tag: () => ({}),
  tint: () => ({})
}))
vi.mock('@expo/ui/jetpack-compose', () => ({
  Column: 'Column',
  DatePicker: 'DatePicker',
  datePickerStyle: 'datePickerStyle',
  DateTimePicker: 'DateTimePicker',
  HorizontalDivider: 'HorizontalDivider',
  Host: 'Host',
  keyboardType: 'keyboardType',
  OutlinedCard: 'OutlinedCard',
  Picker: 'Picker',
  pickerStyle: 'pickerStyle',
  RadioButton: 'RadioButton',
  RNHostView: 'RNHostView',
  Row: 'Row',
  Slider: 'Slider',
  Text: 'Text',
  Toggle: 'Toggle',
  VerticalDivider: 'VerticalDivider'
}))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({
  fillMaxHeight: () => ({}),
  fillMaxWidth: () => ({}),
  paddingAll: () => ({})
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
