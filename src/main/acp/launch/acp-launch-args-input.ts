/** What an ACP spec's `args()` builds its launch line from. */
export type AcpLaunchArgsInput = {
  fullAccess: boolean
  pluginDirs: readonly string[]
  /** Per-chat directories (such as the visuals scratch folder) granted on per-chat processes. */
  additionalDirs?: readonly string[]
  /** The chat's saved model, passed only to specs that launch with it. */
  model?: string
  /** Orca's policy trusts this chat's workspace for this launch; absent keeps agent defaults. */
  preTrustWorkspace?: boolean
}
