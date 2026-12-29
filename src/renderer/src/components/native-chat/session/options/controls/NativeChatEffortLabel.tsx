import { useState } from 'react'
import { KNOWN_EFFORT_LEVELS } from '#shared/agent-session/options/view/effort-level-order'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '#shared/native-chat/input/native-chat-session-options'
import { nativeChatOptionValuesLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import type { NativeChatComposerPickedSwitch } from './native-chat-harness-switcher-options'
import {
  effortSliderLevels,
  splitEffort
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import './native-chat-effort-label.css'

type EffortStep = { value: string; previous: string; direction: 1 | -1 }

// Staged agents and partial reports may not supply the model's level list.
const FALLBACK_LEVELS = [...KNOWN_EFFORT_LEVELS, 'persistent']

function effortDirection(
  from: string,
  to: string,
  choices: readonly SessionOptionSelectChoice[]
): 1 | -1 {
  const [before, after] = [splitEffort(from), splitEffort(to)]
  if (before.ultracode !== after.ultracode) {
    return after.ultracode ? 1 : -1
  }
  const [low, high] = [before.level ?? '', after.level ?? '']
  const levels = effortSliderLevels(choices).stops.map((stop) => stop.value)
  const order = levels.includes(low) && levels.includes(high) ? levels : FALLBACK_LEVELS
  return order.indexOf(high) > order.indexOf(low) ? 1 : -1
}

export function useEffortLabel({
  agent,
  model,
  modelPending,
  effort,
  pendingSwitch,
  optionsLabel
}: {
  agent: string | undefined
  model: SessionOptionDescriptor
  modelPending: boolean
  effort: SessionOptionDescriptor | undefined
  pendingSwitch: NativeChatComposerPickedSwitch | null
  optionsLabel: string
}) {
  const liveModel =
    model.kind.type === 'select' && model.valueSource !== 'unknown'
      ? model.kind.currentValue
      : undefined
  // A pending model can still carry the previous model's level until the agent replies.
  const modelId = modelPending
    ? undefined
    : pendingSwitch
      ? pendingSwitch.model
      : (model.fallbackModel ?? liveModel)
  const live = !pendingSwitch && effort?.kind.type === 'select' ? effort.kind : undefined
  const label = pendingSwitch
    ? optionsLabel
    : effort
      ? nativeChatOptionValuesLabel([effort], say)
      : ''
  const value = label ? (pendingSwitch?.effort ?? live?.currentValue) : undefined
  const [seen, setSeen] = useState({ agent, modelId, value, label })
  const [step, setStep] = useState<EffortStep | null>(null)
  const sameModel = seen.agent === agent && seen.modelId === modelId
  if (!sameModel || seen.value !== value || seen.label !== label) {
    setSeen({ agent, modelId, value, label })
    setStep(
      sameModel && modelId && seen.value && value && seen.value !== value
        ? {
            value,
            previous: seen.label,
            direction: effortDirection(seen.value, value, live?.choices ?? [])
          }
        : null
    )
  }
  return label && optionsLabel.startsWith(label)
    ? { label, step, onEnd: () => setStep(null) }
    : undefined
}

function createDust(direction: 1 | -1) {
  const up = direction === 1
  const count = up ? 11 : 5
  return Array.from({ length: count }, (_, i) => {
    const lane = (i + (Math.random() - 0.5) * 0.35) / (count - 1) - 0.5
    return {
      left: `${50 + lane * (up ? 70 : 42)}%`,
      '--size': `${0.216 + Math.random() * 0.081}em`,
      '--alpha': (up ? 0.414 : 0.324) * (0.7 + Math.random() * 0.3),
      animationDelay: `${48 + Math.random() * 56}ms`,
      animationDuration: `${145 + Math.random() * 41}ms`,
      '--dx': `${(1.35 * lane + Math.random() - 0.5) * (up ? 0.45 : 0.08)}em`,
      '--dy': `${-direction * (0.16 + Math.random() * 0.44)}em`
    }
  })
}

function EffortDust({ direction }: { direction: 1 | -1 }): React.JSX.Element {
  const [dust] = useState(() => createDust(direction))
  return (
    <>
      {dust.map((style) => (
        <span key={style.left} aria-hidden data-effort-dust style={style} />
      ))}
    </>
  )
}

export function NativeChatEffortLabel({
  label,
  step,
  onEnd
}: {
  label: string
  step: EffortStep | null
  onEnd: () => void
}): React.JSX.Element {
  return (
    <span className="relative inline-grid min-w-[3em] place-items-center align-bottom">
      {step ? (
        <span key={step.value} data-effort-step={step.direction} className="grid w-full">
          <span data-effort-dial className="relative text-center">
            <span className="absolute inset-0" aria-hidden>
              {step.previous}
            </span>
            <span className="block" onAnimationEnd={onEnd}>
              {label}
            </span>
          </span>
          <EffortDust direction={step.direction} />
        </span>
      ) : (
        label
      )}
    </span>
  )
}
