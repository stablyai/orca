type LabelledAccount = { id: string; email: string; displayName?: string }

// "joh·w": enough to recognize your own login, not enough to write to it.
function maskedEmail(email: string): string {
  const [local = '', domain] = email.split('@')
  const start = local.slice(0, local.length > 3 ? 3 : 1)
  return domain ? `${start}·${domain.slice(0, 1)}` : start
}

/** A short name per account for the Home Screen, where anyone can read it: the user's own name for the
 * account, else its email cut short. Equal names are numbered in the desktop's account order. */
export function usageAccountLabels(accounts: readonly LabelledAccount[]): Map<string, string> {
  const seen = new Map<string, number>()
  return new Map(
    accounts.map((account) => {
      const name = account.displayName?.trim()
      const label = name && !name.includes('@') ? name : maskedEmail(name || account.email)
      const count = (seen.get(label) ?? 0) + 1
      seen.set(label, count)
      return [account.id, count > 1 ? `${label} ${count}` : label]
    })
  )
}
