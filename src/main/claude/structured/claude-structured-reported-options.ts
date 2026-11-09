/** What Claude itself last reported for the session's options; held picks outrank it. */
export type ClaudeReportedOptions = {
  model?: string
  effort?: string
  ultracode?: boolean
  fastMode?: boolean
  reportedPermissionMode?: string | null
}
