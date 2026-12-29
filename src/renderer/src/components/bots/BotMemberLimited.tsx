// A connector's page or a chat card as a team Member sees it: its state, its controls off, and whom to ask.
export function BotMemberLimited({
  reason,
  children
}: {
  /** Null leaves the page as it is. */
  reason: string | null
  children: React.ReactNode
}): React.JSX.Element {
  return reason ? (
    <fieldset disabled className="group/limited min-w-0">
      <p className="hidden pb-2 text-xs text-muted-foreground group-has-[button]/limited:block">
        {reason}
      </p>
      {children}
    </fieldset>
  ) : (
    <>{children}</>
  )
}
