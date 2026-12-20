import { randomBytes } from 'node:crypto'
import { createDatabase } from '../db'

/**
 * A central DSN carrying an invite code is exchanged for a private password on first use.
 * Returns the DSN to use from then on.
 */
export async function redeemInvite(dsn: string, save: (dsn: string) => void): Promise<string> {
  const url = URL.canParse(dsn) ? new URL(dsn) : null
  if (!url?.password) {
    return dsn
  }
  const central = createDatabase({ config: { dsn } }, 'central')
  try {
    // Unreachable or not upgraded yet: the central copy step reports those.
    const pending = await central
      .query<{ pending: boolean }>('SELECT quibo_invite_pending() AS pending')
      .then(
        ([row]) => row?.pending === true,
        () => false
      )
    if (!pending) {
      return dsn
    }
    const code = decodeURIComponent(url.password)
    url.password = randomBytes(24).toString('base64url')
    await central.transaction(
      async (tx) => {
        await tx.query('SELECT quibo_redeem_invite($1, $2)', [
          code,
          decodeURIComponent(url.password)
        ])
        // Saved before the commit: a failed write must not spend the code.
        save(url.toString())
      },
      // The file write does not roll back.
      { rerun: false }
    )
    return url.toString()
  } finally {
    await central.close()
  }
}
