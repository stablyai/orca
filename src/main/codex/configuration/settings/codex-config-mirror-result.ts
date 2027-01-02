/** What one mirror of ~/.codex into a managed Codex home did. */
export type CodexConfigMirrorResult =
  | { status: 'skipped-missing-source' }
  | { status: 'superseded' }
  | { status: 'refused-indeterminate'; error: unknown }
  | {
      status: 'mirrored'
      preservedConflictKeys: ReadonlySet<string>
      mirroredMcpServerNames: ReadonlySet<string>
      mirroredMcpServerRoot: boolean
      mirroredRefusals: ReadonlySet<string>
      mirroredToolApprovals: ReadonlySet<string> | null
    }
