import { expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'

// Enter on Codex's update screen runs a global install and exits; a woken agent's first message is that Enter.
it('resumes Codex with its startup update screen off, from a recorded command too', () => {
  for (const agentCommand of [undefined, 'codex --dangerously-bypass-approvals-and-sandbox']) {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      agentCommand
    })
    expect(resumed!.launchCommand).toMatch(
      /check_for_update_on_startup=false'? '?resume'? '?thread-1'?$/
    )
  }
})

it('resumes a session recorded under the workspace’s earlier folder from the same place under its new folder', () => {
  const resume = (cwd: string, agent: 'claude' | 'codex' = 'claude') =>
    buildAgentResumeStartupPlan({
      agent,
      providerSession: { key: 'session_id', id: 'thread-1', cwd },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      launchCwd: '/a/proj-moved',
      priorWorktreeIds: ['r1::/a/proj::workspace:f8196a82-82b6-4f68-867e-f98dd634a238']
    })!.launchCommand
  expect(resume('/a/proj')).toBe("cd '/a/proj-moved' && claude '--resume' 'thread-1'")
  expect(resume('/a/proj/src')).toBe("cd '/a/proj-moved/src' && claude '--resume' 'thread-1'")
  expect(resume('/a/project')).toBe("cd '/a/project' && claude '--resume' 'thread-1'")
  expect(resume('/a/proj', 'codex')).toMatch(/^cd '\/a\/proj-moved' && .*'tui\.resume_cwd=current'/)
  expect(resume('/a/proj-moved/src', 'codex')).not.toContain('tui.resume_cwd')
})
