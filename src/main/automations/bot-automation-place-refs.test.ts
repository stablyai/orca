import { describe, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger } from '../../shared/automation-event-triggers'
import {
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../connector-cloud/connector-ref-resolution'
import { withPlaceRefs } from './bot-automation-place-refs'

describe('withPlaceRefs: project=', () => {
  const webRef = 'linear:org-1:project:p-web'
  const teamRef = 'linear:org-1:team:t-eng'

  it('resolves project names to refs, keeps saved project refs, and refuses without lookup', async () => {
    const resolve = vi.fn<ConnectorRefResolver>(async (_agentId, source, role, input) => {
      if (source === 'linear' && role === 'project' && input === 'Web App') {
        return { ref: webRef, label: 'Web App' }
      }
      throw new Error(`unexpected lookup: ${source} ${role} ${input}`)
    })
    const rule: AutomationEventTrigger = {
      id: 'r1',
      source: 'linear',
      event: 'issue_created',
      project: ['Web App']
    }

    const resolved = await withPlaceRefs(resolve, 'agent-1', { on: [rule] })
    expect(resolved.on).toEqual([{ ...rule, project: [webRef], names: { [webRef]: 'Web App' } }])
    expect(resolve).toHaveBeenCalledTimes(1)

    // Keeping an already-saved project ref reuses its saved name without calling the cloud again.
    const kept = await withPlaceRefs(
      resolve,
      'agent-1',
      { on: [{ ...rule, project: [webRef] }] },
      { on: resolved.on }
    )
    expect(kept.on).toEqual([{ ...rule, project: [webRef], names: { [webRef]: 'Web App' } }])
    expect(resolve).toHaveBeenCalledTimes(1)

    // No older cloud matches a project, so offline lookup refuses instead of saving a raw name.
    await expect(withPlaceRefs(null, 'agent-1', { on: [rule] })).rejects.toThrow(
      'project= needs this computer\'s Quibo Cloud to look up "Web App"'
    )
  })

  it('does not reuse a saved team ref as a project ref when roles differ', async () => {
    const resolve = vi.fn<ConnectorRefResolver>(async () => {
      throw new Error('Nothing reaches that project')
    })
    const saved: AutomationEventTrigger = {
      id: 'r1',
      source: 'linear',
      event: 'issue_created',
      in: [teamRef],
      names: { [teamRef]: 'ENG' }
    }
    const edited: AutomationEventTrigger = {
      id: 'r1',
      source: 'linear',
      event: 'issue_created',
      project: [teamRef]
    }

    await expect(
      withPlaceRefs(resolve, 'agent-1', { on: [edited] }, { on: [saved] })
    ).rejects.toThrow('Nothing reaches that project')
    expect(resolve).toHaveBeenCalledWith('agent-1', 'linear', 'project', teamRef)
  })
})

describe('withPlaceRefs: resultsTo', () => {
  it('refuses unreachable Slack channels and Linear issues', async () => {
    const resolve = vi.fn<ConnectorRefResolver>(async (_agentId, source, _role, input) => {
      throw new ConnectorRefNotFoundError(
        `Nothing the bot reaches in ${source} matches "${input}".`
      )
    })

    await expect(
      withPlaceRefs(resolve, 'agent-1', { resultsTo: { channel: 'C0123ABCD' } })
    ).rejects.toThrow('Nothing the bot reaches in slack matches "C0123ABCD".')

    await expect(
      withPlaceRefs(resolve, 'agent-1', { resultsTo: { linearIssue: 'ENG-123' } })
    ).rejects.toThrow('Nothing the bot reaches in linear matches "ENG-123".')
  })

  it('keeps legacy fallback on transient lookup errors', async () => {
    const resolve = vi.fn<ConnectorRefResolver>(async () => {
      throw new Error("Quibo Cloud couldn't look up the target")
    })

    const slack = await withPlaceRefs(resolve, 'agent-1', {
      resultsTo: { channel: 'c0123abcd' }
    })
    expect(slack.resultsTo).toEqual({ channel: 'C0123ABCD' })

    const linear = await withPlaceRefs(resolve, 'agent-1', {
      resultsTo: { linearIssue: 'ENG-123' }
    })
    expect(linear.resultsTo).toEqual({ linearIssue: 'ENG-123' })
  })
})
