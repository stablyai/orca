import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatEffortSlider, type NativeChatEffortStop } from './NativeChatEffortSlider'
import '../../../appearance/native-chat-appearance.css'

const LEVELS: NativeChatEffortStop[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh', name: 'Extra High' },
  { value: 'max', label: 'Max' }
]
const SIZERS = ['Default', ...LEVELS.map((level) => level.label), '—']

function Slider(props: {
  initial: string | undefined
  stops?: NativeChatEffortStop[]
  dimmed?: boolean
  disabled?: boolean
  unsetText?: string
  /** Chat UI size in px; the slider's geometry follows it through `--spacing`. */
  uiSize?: number
}): React.JSX.Element {
  const [value, setValue] = useState(props.initial)
  const uiSize: React.CSSProperties & { '--chat-ui-font-size'?: string } = props.uiSize
    ? { '--chat-ui-font-size': `${props.uiSize}px` }
    : {}
  return (
    <div className="native-chat-appearance flex bg-popover px-3 pt-8 pb-3" style={uiSize}>
      <NativeChatEffortSlider
        stops={props.stops ?? LEVELS}
        value={value}
        onValueChange={setValue}
        ariaLabel="Effort"
        emptyReason="This model has no effort levels."
        labelSizers={SIZERS}
        unsetText={props.unsetText}
        contextLabel="Fable 5.2"
        dimmed={props.dimmed}
        disabled={props.disabled}
      />
    </div>
  )
}

export const rest = defineFixture({ width: 360, render: () => <Slider initial="high" /> })

export const lowest = defineFixture({ width: 360, render: () => <Slider initial="low" /> })

export const highest = defineFixture({ width: 360, render: () => <Slider initial="max" /> })

const holdThumb = async (frame: HTMLElement): Promise<void> => {
  const slider = frame.querySelector<HTMLElement>('[role="slider"]')
  const rect = slider?.getBoundingClientRect()
  if (!slider || !rect) {
    return
  }
  slider.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    })
  )
  await new Promise((resolve) => setTimeout(resolve, 250))
}

/** The smallest and largest chat UI sizes: the track, thumb and tab scale together. */
export const smallUi = defineFixture({
  width: 360,
  render: () => <Slider initial="high" uiSize={12} />,
  interact: holdThumb
})

export const largeUi = defineFixture({
  width: 420,
  render: () => <Slider initial="high" uiSize={20} />,
  interact: holdThumb
})

/** A pointer holding the thumb: the ring and the model · level tab show. */
export const picking = defineFixture({
  width: 360,
  render: () => <Slider initial="high" />,
  interact: holdThumb
})

export const agentDefault = defineFixture({
  width: 360,
  render: () => <Slider initial={undefined} unsetText="Default" />
})

export const underUltracode = defineFixture({
  width: 360,
  render: () => <Slider initial="xhigh" dimmed />
})

export const noLevels = defineFixture({
  width: 360,
  render: () => <Slider initial={undefined} stops={[]} disabled />
})
