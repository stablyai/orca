import type { ReactNode } from 'react'
import { AccountCutText } from './account-cut-text'

/** A provider's own row: its name, then the account in use, small and quiet. */
export function ProviderRowName({
  title,
  matches,
  summary
}: {
  title: ReactNode
  /** How many accounts a search found, such as "1/3". */
  matches?: ReactNode
  summary?: string | null
}): React.JSX.Element {
  return (
    <span className="col-start-1 row-start-1 flex min-h-10 min-w-0 items-center gap-2 @min-[596px]/providers:pr-28 @max-[250px]/providers:-ml-3 @max-[250px]/providers:gap-1">
      <span className="shrink-0 font-semibold text-settings-heading @max-[340px]/providers:shrink @max-[340px]/providers:[overflow-wrap:anywhere]">
        {title}
      </span>
      {matches}
      {summary ? (
        <span className="min-w-0 @max-[596px]/providers:hidden">
          <AccountCutText text={summary} className="text-xs font-normal text-muted-foreground" />
        </span>
      ) : null}
    </span>
  )
}
