/** Automations: the list, a flow's detail, its CRUD, and a run's manual start, resume, cancel and
 *  approve; spread into the execution-host routes. */
export const MOBILE_AUTOMATION_RPC_METHODS = [
  'automation.list',
  'automation.show',
  'automation.create',
  'automation.update',
  'automation.delete',
  'automation.runNow',
  'automation.runs',
  'automation.runResume',
  'automation.runCancel',
  'automation.runApprove'
] as const
