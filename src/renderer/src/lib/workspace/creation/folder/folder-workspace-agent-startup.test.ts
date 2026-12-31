import { describe, expect, it } from 'vitest'
import { buildFolderWorkspaceLinkedStartupPlan } from './folder-workspace-agent-startup'

describe('buildFolderWorkspaceLinkedStartupPlan scoped permissions', () => {
  it('applies folder ask override over global full-access default for linked work-item folder launches', () => {
    const plan = buildFolderWorkspaceLinkedStartupPlan({
      agent: 'claude',
      settings: {
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          '/home/user/restricted': { default: 'ask' }
        }
      },
      linkedWorkItem: {
        provider: 'github',
        type: 'issue',
        number: 42,
        title: 'Fix auth check',
        url: 'https://github.com/example/repo/issues/42'
      },
      note: 'Investigate the issue',
      agentCmdOverrides: undefined,
      permissionScope: { cwd: '/home/user/restricted' },
      platform: 'linux',
      isRemote: false
    })

    expect(plan).not.toBeNull()
    expect(plan?.launchCommand).not.toContain('--dangerously-skip-permissions')
    expect(plan?.launchCommand).toMatch(/--permission-mode['"]?\s+['"]?default/)
  })
})
