import { describe, expect, it } from 'vitest'
import { getAutomationSourceDisplay } from './automation-source-display'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

function giteaSource(baseUrl: string): TaskSourceContext {
  return {
    kind: 'task-source',
    provider: 'gitea',
    projectId: 'project',
    hostId: 'local',
    providerIdentity: { provider: 'gitea', baseUrl, owner: 'team', repo: 'app' }
  }
}

describe('Gitea automation source labels', () => {
  it('tells apart the same owner/repo on two servers', () => {
    const one = getAutomationSourceDisplay(giteaSource('https://git.one.example/'))
    const two = getAutomationSourceDisplay(giteaSource('https://git.two.example/forge'))
    expect(one?.label).toContain('git.one.example/team/app')
    expect(two?.label).toContain('git.two.example/forge/team/app')
  })
})
