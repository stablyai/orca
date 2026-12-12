import { describe, expect, it } from 'vitest'
import { getSetupScriptPromptDismissalKey } from '@/runtime/repo-hooks/setup-script-prompt'
import { resolveSetupScriptPromptDismissal } from './useSetupScriptPromptDismissal'

describe('resolveSetupScriptPromptDismissal', () => {
  it('keeps a recipe dismissal across workspaces without leaking a local dismissal to an SSH twin', () => {
    const firstWorkspace = resolveSetupScriptPromptDismissal(
      { id: 'vm-checkout-1', connectionId: null, executionHostId: 'runtime:env-1' },
      'source-repo',
      []
    )
    expect(firstWorkspace.isDismissed).toBe(false)
    const dismissed = [getSetupScriptPromptDismissalKey(firstWorkspace.dismissalRepoHostIdentity)]

    const nextWorkspace = resolveSetupScriptPromptDismissal(
      { id: 'vm-checkout-2', connectionId: null, executionHostId: 'runtime:env-2' },
      'source-repo',
      dismissed
    )
    expect(nextWorkspace.isDismissed).toBe(true)

    const local = resolveSetupScriptPromptDismissal(
      { id: 'repo', connectionId: null, executionHostId: null },
      undefined,
      []
    )
    const sshTwin = resolveSetupScriptPromptDismissal(
      { id: 'repo', connectionId: 'ssh-target', executionHostId: null },
      undefined,
      [getSetupScriptPromptDismissalKey(local.dismissalRepoHostIdentity)]
    )
    expect(sshTwin.isDismissed).toBe(false)
  })
})
