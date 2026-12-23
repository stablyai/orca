import type React from 'react'

export function HealthBar({
  label,
  value,
  percent,
  muted = false
}: {
  label: string
  value: React.ReactNode
  percent: number
  /** The value is not current, so its size is no warning. */
  muted?: boolean
}): React.JSX.Element {
  const clamped = Math.max(0, Math.min(100, percent))
  const tone = muted ? 'bg-[#3f3f46]' : clamped >= 85 ? 'bg-[#fbbf24]' : 'bg-[#a1a1aa]'
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[12px]">
        <span className="shrink-0 text-[#a1a1aa]">{label}</span>
        <span
          className={`text-right font-mono text-[11.5px] ${muted ? 'text-[#a1a1aa]' : 'text-[#ececef]'}`}
        >
          {value}
        </span>
      </div>
      <div className="h-[5px] overflow-hidden rounded-full bg-[#1c1c20]">
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  )
}
