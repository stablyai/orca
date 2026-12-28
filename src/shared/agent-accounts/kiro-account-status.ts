/** What `kiro-cli whoami` reports on a host; `signInEnv` pins the KIRO_HOME its chats launch with. */
export type KiroAccountStatus =
  | { state: 'notInstalled' }
  | { state: 'signedOut'; signInEnv: Record<string, string> }
  | { state: 'signedIn'; email: string | null; loginMethod: string | null }
