import type {
  Automation,
  AutomationOnNoReusableSession,
  AutomationUpdateInput,
  AutomationWorkspaceMode
} from '../../../../shared/automations/automation-definition'

type AutomationSessionReusePolicy = {
  reuseSession?: boolean
  onNoReusableSession?: AutomationOnNoReusableSession
  workspaceMode?: AutomationWorkspaceMode
}

export function assertAutomationSessionReusePolicy(input: AutomationSessionReusePolicy): void
export function assertAutomationSessionReusePolicy(
  current: Pick<Automation, 'reuseSession' | 'workspaceMode'>,
  patch: Pick<AutomationUpdateInput, 'reuseSession' | 'onNoReusableSession'>,
  targetChanged: boolean
): void
export function assertAutomationSessionReusePolicy(
  input: AutomationSessionReusePolicy | Pick<Automation, 'reuseSession' | 'workspaceMode'>,
  patch?: Pick<AutomationUpdateInput, 'reuseSession' | 'onNoReusableSession'>,
  targetChanged?: boolean
): void {
  const policy: AutomationSessionReusePolicy = patch
    ? {
        reuseSession: patch.reuseSession ?? input.reuseSession,
        onNoReusableSession: patch.onNoReusableSession,
        workspaceMode: targetChanged ? 'existing' : input.workspaceMode
      }
    : { reuseSession: input.reuseSession, workspaceMode: input.workspaceMode }
  if (policy.reuseSession && policy.workspaceMode !== 'existing') {
    throw new Error('Session reuse requires an existing workspace target.')
  }
  if (policy.onNoReusableSession && !policy.reuseSession) {
    throw new Error('Skipping an unusable previous session requires session reuse.')
  }
}
