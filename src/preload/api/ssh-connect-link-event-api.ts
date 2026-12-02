/** A raw `orca://ssh/...` link main holds for the window until it asks; the renderer validates it. */
export type SshConnectLinkEventApi = {
  onOpenSshConnectLink: (callback: (link: string) => void) => () => void
  consumePendingSshConnectLink: () => Promise<string | null>
}
