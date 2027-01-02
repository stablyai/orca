let retired = false

/** Set by the hook install: this host's Claude goes without Orca's PermissionRequest hook. */
export function setClaudeApprovalHookRetired(value: boolean): void {
  retired = value
}

/** Only then do Claude's terminal reports stand in for that hook. */
export function isClaudeApprovalHookRetired(): boolean {
  return retired
}
