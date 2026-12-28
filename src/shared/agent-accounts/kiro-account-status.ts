/** What `kiro-cli whoami` reports on a host. A signed-out answer also names the program and
 *  `KIRO_HOME` a new Kiro chat on that host launches with, so sign-in can run that same CLI. */
export type KiroAccountStatus =
  | { state: 'notInstalled' }
  | {
      state: 'signedOut'
      signInEnv: Record<string, string>
      program: string
      prefixArgs: string[]
    }
  | { state: 'signedIn'; email: string | null; loginMethod: string | null }
