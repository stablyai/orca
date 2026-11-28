/** Add project from the phone: the host's own add/clone/create rules, run on the host the phone names, and a
 *  project group's folder workspace. Spread into the execution-host routes; gated on mobile.project-admission.v1. */
export const MOBILE_PROJECT_ADMISSION_RPC_METHODS = [
  'repo.add',
  'repo.checkCloneTarget',
  'repo.clone',
  'repo.create',
  'repo.defaultCreateParent',
  // Also admits agent.launch's create-folder-workspace target (agent-launch-target-authorization.ts).
  // The host checks the group's setup trust itself and reports a script it skipped.
  'folderWorkspace.create'
] as const
