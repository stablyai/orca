import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  PluginDeclarativeChild,
  PluginDeclarativeNode,
  PluginDeclarativeTone
} from '../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { PluginDeclarativeView } from './PluginDeclarativeView'
import type { PluginDeclarativeEmit } from './PluginDeclarativeControls'

const ignoreEvent: PluginDeclarativeEmit = () => {}

const TONES: PluginDeclarativeTone[] = ['neutral', 'accent', 'success', 'warning', 'danger']
const VARIANTS = ['solid', 'outline', 'ghost'] as const

const buttonToneTree: PluginDeclarativeNode = {
  type: 'Stack',
  props: { gap: 'sm' },
  children: TONES.map((tone): PluginDeclarativeChild => ({
    type: 'Row',
    props: { gap: 'sm', align: 'center' },
    children: [
      { type: 'Text', props: { size: 'sm', weight: 'medium' }, children: [tone] },
      ...VARIANTS.map((variant): PluginDeclarativeNode => ({
        type: 'Button',
        props: { variant, tone },
        children: [variant]
      }))
    ]
  }))
}

const iconButtonToneTree: PluginDeclarativeNode = {
  type: 'Stack',
  props: { gap: 'sm' },
  children: TONES.map((tone): PluginDeclarativeChild => ({
    type: 'Row',
    props: { gap: 'sm', align: 'center' },
    children: [
      { type: 'Text', props: { size: 'sm', weight: 'medium' }, children: [tone] },
      ...(['outline', 'ghost', undefined] as const).map((variant): PluginDeclarativeNode => ({
        type: 'IconButton',
        props: {
          icon: 'warning',
          label: `${tone} ${variant ?? 'default'}`,
          tone,
          ...(variant ? { variant } : {})
        },
        children: []
      }))
    ]
  }))
}

export const buttonTones = defineFixture({
  width: 560,
  render: () => <PluginDeclarativeView tree={buttonToneTree} onEvent={ignoreEvent} />
})

export const iconButtonTones = defineFixture({
  width: 440,
  render: () => <PluginDeclarativeView tree={iconButtonToneTree} onEvent={ignoreEvent} />
})
