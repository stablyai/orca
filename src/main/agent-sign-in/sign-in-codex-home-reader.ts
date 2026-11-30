type CodexHomeReader = (input: { launchEnv: Record<string, string> }) => Promise<string | null>

let reader: CodexHomeReader | null = null

/** The host's Codex launch-home read with its disk checks off the main thread; set at startup. */
export function setSignInCodexHomeReader(next: CodexHomeReader | null): void {
  reader = next
}

export function signInCodexHomeReader(): CodexHomeReader | null {
  return reader
}
