// The web shell resolves the catalog's .web twins; this vitest graph resolves .ios (the
// extension list carries no .web), so each control is mocked to its web twin and driven through
// the engine's bound paths. A control that renders but never commits — the web build's
// children-only stub for the @expo/ui natives — fails on its bound value staying put.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { A2UIEngineProvider, A2UIRenderer } from '@genui/a2ui-react-native'
import type { A2uiWireMessage } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { getMobileA2uiEngine } from './mobile-a2ui-engine-registry'
import { mobileA2uiEnvelopeShim } from './mobile-a2ui-envelope-shim'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  Image: 'Image',
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  },
  Text: 'Text',
  TextInput: 'TextInput',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  View: 'View'
}))

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Copy: 'Copy',
  ExternalLink: 'ExternalLink',
  Image: 'Image',
  Square: 'Square',
  SquareCheck: 'SquareCheck',
  TextWrap: 'TextWrap'
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

const { interactive } = vi.hoisted(() => ({
  interactive: '../../../../packages/a2ui-react-native/src/components/interactive'
}))
vi.mock(`${interactive}/Slider`, () => import(`${interactive}/Slider.web`))
vi.mock(`${interactive}/CheckBox`, () => import(`${interactive}/CheckBox.web`))
vi.mock(`${interactive}/TextField`, () => import(`${interactive}/TextField.web`))
vi.mock(`${interactive}/ChoicePicker`, () => import(`${interactive}/ChoicePicker.web`))
vi.mock(`${interactive}/DateTimeInput`, () => import(`${interactive}/DateTimeInput.web`))

const V1_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

type ControlComponent = Record<string, unknown> & { component: string }

const createSurface = (
  components: ControlComponent[],
  dataModel: Record<string, unknown>
): A2uiWireMessage => ({
  version: '1.0',
  createSurface: {
    surfaceId: 'control_surface',
    catalogId: V1_CATALOG_ID,
    components: [{ id: 'root', ...components[0] }, ...components.slice(1)] as Array<
      Record<string, unknown> & { id: string; component: string }
    >,
    dataModel
  }
})

const mounted: ReactTestRenderer[] = []

function controlTree(
  sessionId: string,
  components: ControlComponent[],
  dataModel: Record<string, unknown>
): ReactTestRenderer {
  const engine = getMobileA2uiEngine(sessionId, () => {})
  engine.applyEnvelopes(mobileA2uiEnvelopeShim(createSurface(components, dataModel)))
  let renderer: ReactTestRenderer | null = null
  act(() => {
    renderer = create(
      <A2UIEngineProvider engine={engine}>
        <A2UIRenderer surfaceId="control_surface" onAction={() => {}} />
      </A2UIEngineProvider>
    )
  })
  mounted.push(renderer!)
  return renderer!
}

const valueAt = (engineSession: string, path: string): unknown =>
  getMobileA2uiEngine(engineSession, () => {})
    .getSurface('control_surface')
    ?.dataModel.get(path)

afterEach(() => {
  for (const tree of mounted) {
    act(() => tree.unmount())
  }
  mounted.length = 0
})

describe('a2ui catalog controls on web', () => {
  it('slider commits the track position to its bound path', () => {
    const tree = controlTree(
      'slider-session',
      [{ component: 'Slider', min: 0, max: 100, value: { '@path': '/level' }, label: 'Level' }],
      { level: 10 }
    )
    const track = tree.root.findAll((node) => node.props.onResponderGrant !== undefined)[0]
    act(() => track!.props.onLayout({ nativeEvent: { layout: { width: 100 } } }))
    act(() => track!.props.onResponderGrant({ nativeEvent: { locationX: 50 } }))
    expect(valueAt('slider-session', '/level')).toBe(50)
  })

  it('check box commits its toggle to its bound path', () => {
    const tree = controlTree(
      'checkbox-session',
      [{ component: 'CheckBox', value: { '@path': '/checked' }, label: 'Ready' }],
      { checked: false }
    )
    const toggle = tree.root.findAll((node) => node.props.accessibilityRole === 'checkbox')[0]
    act(() => toggle!.props.onPress())
    expect(valueAt('checkbox-session', '/checked')).toBe(true)
  })

  it('text field commits its text to its bound path', () => {
    const tree = controlTree(
      'textfield-session',
      [{ component: 'TextField', value: { '@path': '/text' }, label: 'Name' }],
      { text: '' }
    )
    const input = tree.root.findAll((node) => String(node.type) === 'TextInput')[0]
    act(() => input!.props.onChangeText('hello'))
    expect(valueAt('textfield-session', '/text')).toBe('hello')
  })

  it('choice picker commits the pressed option to its bound path', () => {
    const tree = controlTree(
      'choice-session',
      [
        {
          component: 'ChoicePicker',
          options: [
            { label: 'Red', value: 'red' },
            { label: 'Blue', value: 'blue' }
          ],
          value: { '@path': '/choice' }
        }
      ],
      { choice: [] }
    )
    const row = tree.root.findAll((node) => node.props.accessibilityRole === 'radio')[0]
    act(() => row!.props.onPress())
    expect(valueAt('choice-session', '/choice')).toEqual(['red'])
  })

  it('date input commits its parsed date to its bound path', () => {
    const tree = controlTree(
      'date-session',
      [
        {
          component: 'DateTimeInput',
          value: { '@path': '/when' },
          enableDate: true,
          enableTime: false
        }
      ],
      { when: '2026-05-04' }
    )
    const input = tree.root.findAll((node) => String(node.type) === 'TextInput')[0]
    act(() => input!.props.onChangeText('2026-05-06'))
    act(() => input!.props.onBlur({ nativeEvent: { text: '2026-05-06' } }))
    // The commit writes the ISO form the native path writes: the local midnight of the typed day.
    expect(valueAt('date-session', '/when')).toBe(new Date(2026, 4, 6).toISOString())
  })
})

describe('the web selection controls keyboard', () => {
  it('toggles the check box with Space', () => {
    const tree = controlTree(
      'space-session',
      [{ component: 'CheckBox', value: { '@path': '/checked' }, label: 'Ready' }],
      { checked: false }
    )
    const pressable = tree.root.findAll((node) => node.props.accessibilityRole === 'checkbox')[0]
    act(() => pressable!.props.onKeyDown({ key: ' ', preventDefault: () => {} }))
    expect(valueAt('space-session', '/checked')).toBe(true)
  })

  it('moves and selects the picker with arrows', () => {
    const tree = controlTree(
      'picker-keys-session',
      [
        {
          component: 'ChoicePicker',
          options: [
            { label: 'Red', value: 'red' },
            { label: 'Blue', value: 'blue' }
          ],
          value: { '@path': '/choice' }
        }
      ],
      { choice: [] }
    )
    const group = tree.root.findAll((node) => node.props.role === 'radiogroup')[0]
    act(() => group!.props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {} }))
    expect(valueAt('picker-keys-session', '/choice')).toEqual(['blue'])
  })
})
