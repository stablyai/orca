import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'

export function NumericProbeInput({
  id,
  min,
  max,
  value,
  disabled,
  onCommit
}: {
  id: string
  min: number
  max: number
  value: number
  disabled: boolean
  onCommit: (value: number) => Promise<boolean>
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(value))
  const editing = useRef(false)
  useEffect(() => {
    if (!editing.current) {
      setDraft(String(value))
    }
  }, [value])
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      disabled={disabled}
      value={draft}
      onFocus={() => {
        editing.current = true
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        editing.current = false
        const parsed = draft.trim() ? Number(draft) : Number.NaN
        const next = Number.isFinite(parsed)
          ? Math.min(max, Math.max(min, Math.trunc(parsed)))
          : value
        setDraft(String(next))
        if (next !== value) {
          void onCommit(next).then(
            (saved) => {
              if (!saved) {
                setDraft(String(value))
              }
            },
            () => setDraft(String(value))
          )
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
      className="h-7 w-20 shrink-0 text-right"
    />
  )
}
