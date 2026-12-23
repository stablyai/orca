export type AcpSignInWatch = {
  /** Returns a valid link, null for a malformed sign-in line, or undefined for other output. */
  read(line: string, source: 'stdout' | 'stderr'): string | null | undefined
  answered?(signedIn: boolean): void
  /** Keeps the connection open for sign-in instead of closing it signed out. */
  link?(link: string): void
}
