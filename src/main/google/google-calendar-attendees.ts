import { GoogleToolError } from './google-api-client'

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** `--with` entries (`sam@x.com` or `"Lee, Sam" <sam@x.com>`) as lowercased addresses. */
export function attendeeEmails(entries: string[]): string[] {
  return entries.map((entry) => {
    const email = (/<([^<>]+)>/.exec(entry)?.[1] ?? entry).trim().toLowerCase()
    if (!EMAIL.test(email)) {
      throw new GoogleToolError(
        `"${entry.slice(0, 80)}" isn't an email address. \`orca contacts find <name>\` looks one up.`
      )
    }
    return email
  })
}
