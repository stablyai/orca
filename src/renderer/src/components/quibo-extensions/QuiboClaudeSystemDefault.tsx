import { useTranslate } from '@/i18n/use-translate'
import type { ClaudeAccountWorkers } from '@/lib/agent-session/accounts/claude/claude-account-workers'
import { AccountCard } from '../settings/accounts/account-card'
import { claudeAccountWorkersLine } from '../settings/accounts/claude/claude-account-workers-line'

/** Hides an unused System default that repeats a saved account, and counts one that is its own account. */
export function claudeSystemDefaultView({
  email,
  active,
  needsSignIn,
  savedAccounts,
  savedCount
}: {
  email: string | null | undefined
  active: boolean
  needsSignIn: boolean
  savedAccounts: readonly { email: string }[]
  savedCount: number | undefined
}): { hidden: boolean; count: number | undefined } {
  const hidden =
    !active &&
    Boolean(email) &&
    savedAccounts.some((account) => account.email.toLowerCase() === email?.toLowerCase())
  const isOwnAccount = !hidden && (Boolean(email) || active) && !needsSignIn
  return {
    hidden,
    count: savedCount === undefined ? undefined : savedCount + (isOwnAccount ? 1 : 0)
  }
}

/** The System default card, with the Claude sessions that use it under its detail. */
export function ClaudeSystemDefaultCard({
  workers,
  detail,
  ...card
}: React.ComponentProps<typeof AccountCard> & {
  workers: ClaudeAccountWorkers | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <AccountCard
      {...card}
      detail={
        <>
          {detail}
          {claudeAccountWorkersLine(workers, t)}
        </>
      }
    />
  )
}
