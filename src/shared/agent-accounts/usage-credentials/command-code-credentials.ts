/** Where a key Orca did not save comes from: the CLI's env override or its `cmd login` file. */
export type CommandCodeCliCredentialSource = 'environment' | 'cli-login'

/** Presence only: the key never leaves main. */
export type CommandCodeCredentialsStatus = {
  /** A key saved in Orca, which takes precedence over the CLI's credentials. */
  apiKeyConfigured: boolean
  /** Set only when no Orca key is saved and the CLI's credentials are used instead. */
  cliCredentialSource?: CommandCodeCliCredentialSource | null
}
