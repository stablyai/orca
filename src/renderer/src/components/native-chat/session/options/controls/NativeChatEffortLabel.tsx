import './native-chat-effort-label.css'

export function createEffortStep(value: string, previous: string, direction: 1 | -1) {
  const up = direction === 1
  const count = up ? 11 : 5
  const dust = Array.from({ length: count }, (_, i) => {
    const lane = (i + (Math.random() - 0.5) * 0.35) / (count - 1) - 0.5
    return {
      left: `${50 + lane * (up ? 70 : 42)}%`,
      '--size': `${0.24 + Math.random() * 0.09}em`,
      '--alpha': (up ? 0.46 : 0.36) * (0.7 + Math.random() * 0.3),
      animationDelay: `${48 + Math.random() * 56}ms`,
      animationDuration: `${145 + Math.random() * 41}ms`,
      '--dx': `${(1.35 * lane + Math.random() - 0.5) * (up ? 0.45 : 0.08)}em`,
      '--dy': `${-direction * (0.16 + Math.random() * 0.44)}em`
    }
  })
  return { value, previous, direction, dust }
}

export type EffortStep = ReturnType<typeof createEffortStep>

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
          {step.dust.map((style) => (
            <span key={style.left} aria-hidden data-effort-dust style={style} />
          ))}
        </span>
      ) : (
        label
      )}
    </span>
  )
}
