import type { ReactNode } from 'react'

/** Title row of a skill setup card; the error sits under the title. */
export function SkillSetupCardHeader({
  leading,
  icon,
  title,
  status,
  error
}: {
  leading: ReactNode
  icon: ReactNode
  title: string
  status: ReactNode
  error: string | null
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-4">
      {leading}
      {icon ? (
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
          {icon}
        </div>
      ) : null}
      <div className="min-w-0 flex-1 self-center">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-[15px] font-semibold leading-tight text-foreground">{title}</h3>
          {status}
        </div>
        {error ? <p className="mt-1 text-[12px] text-destructive wrap-anywhere">{error}</p> : null}
      </div>
    </div>
  )
}
