import { describe, expect, it } from 'vitest'
import type { AgentCliUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  agentCliUpdatePastFailedAttempt,
  agentCliUpdateStartable,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  readAgentCliUpdateCheckReply,
  reconcileAgentCliUpdateCheck,
  type AgentCliUpdateCheckReply,
  type AgentCliUpdateCheckSnapshot
} from './agent-cli-update-check-reply'

const offer: AgentCliUpdate = {
  agent: 'claude',
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  command: 'claude update',
  runnable: true
}
const lost: AgentCliUpdateRun = {
  phase: 'failed',
  attempt: 1,
  unknown: true,
  targetVersion: '2.0.0',
  output: '',
  finishedAt: 1
}
const reply = (value: Partial<AgentCliUpdateCheckReply>): AgentCliUpdateCheckReply => ({
  updates: [],
  current: [],
  verifiedVersions: {},
  disabled: false,
  ...value
})
// A check sent after `host`'s runs, on a host that can (`verifies`) or cannot verify versions.
const sentAfter = (
  host: AgentCliUpdateHost,
  verifies: boolean,
  explicit: boolean
): AgentCliUpdateCheckSnapshot => {
  const failed = Object.entries(host.runs).flatMap(([agent, run]) =>
    agent === 'claude' && run?.phase === 'failed' ? ['claude' as const] : []
  )
  const reconciles = failed.filter((agent) => {
    const run = host.runs[agent]
    return verifies
      ? run?.phase === 'failed' && !!run.targetVersion
      : explicit && run?.phase === 'failed' && !!run.unknown && !run.blocked
  })
  return {
    initialRuns: host.runs,
    verify: verifies ? reconciles : [],
    reconciles,
    verifies,
    sentAt: 2
  }
}

describe('a version read is not proof an updater stopped', () => {
  it.each([
    { name: 'a passive check on a host that cannot verify', verifies: false, explicit: false },
    { name: 'a Check on a host that cannot verify', verifies: false, explicit: true },
    { name: 'a Check on a verifying host without a target', verifies: true, explicit: true }
  ])('keeps a lost reply unconfirmed after $name reads it current', ({ verifies, explicit }) => {
    const untargeted: AgentCliUpdateRun = {
      phase: 'failed',
      attempt: 1,
      unknown: true,
      output: '',
      finishedAt: 1
    }
    const run = verifies ? untargeted : lost
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: run } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, verifies, explicit),
      reply({ current: ['claude'] }),
      5
    )

    expect(next.runs.claude).toMatchObject({ phase: 'failed', attempt: 1, unknown: true })
    expect(next.updated).toBeUndefined()
    // A later offer does not open an update while the earlier one may still be running.
    expect(
      agentCliUpdateStartable({ agent: 'claude', update: offer, run: next.runs.claude ?? null })
    ).toBe(false)
  })

  it('settles a lost reply only from a verified version at its target', () => {
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: lost } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, true, true),
      reply({ current: ['claude'], verifiedVersions: { claude: '2.0.0' } }),
      5
    )

    expect(next.runs.claude).toEqual({ phase: 'verified', attempt: 1, version: '2.0.0' })
    expect(next.updates).toEqual([])
  })

  it('still settles an answered failure once the CLI reads current', () => {
    const answered: AgentCliUpdateRun = {
      phase: 'failed',
      attempt: 1,
      targetVersion: '2.0.0',
      output: 'npm error',
      finishedAt: 1
    }
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: answered } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, false, false),
      reply({ current: ['claude'] }),
      5
    )

    expect(next.runs.claude).toBeUndefined()
  })
})

describe('a verified Check clears the outdated notice', () => {
  it('marks the CLI updated when no offer remains', () => {
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: lost } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, true, true),
      reply({ verifiedVersions: { claude: '2.0.0' } }),
      5
    )

    expect(next.updated).toEqual({ claude: true })
  })

  it('keeps a newer release offered instead of claiming the CLI current', () => {
    const newer: AgentCliUpdate = { ...offer, installedVersion: '2.0.0', latestVersion: '3.0.0' }
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: lost } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, true, true),
      reply({ updates: [newer], verifiedVersions: { claude: '2.0.0' } }),
      5
    )

    expect(next.runs.claude).toMatchObject({ phase: 'verified', version: '2.0.0' })
    expect(next.updates).toEqual([newer])
    expect(next.updated).toBeUndefined()
  })

  it('leaves an attempt that changed while the check was out', () => {
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: lost } }
    const check = sentAfter(host, true, true)
    const retried: AgentCliUpdateHost = {
      updates: [offer],
      runs: { claude: { phase: 'running', attempt: 2 } }
    }

    const next = reconcileAgentCliUpdateCheck(
      retried,
      check,
      reply({ verifiedVersions: { claude: '2.0.0' } }),
      5
    )

    expect(next.runs.claude).toEqual({ phase: 'running', attempt: 2 })
    expect(next.updated).toBeUndefined()
  })
})

describe('malformed check answers', () => {
  it('drops malformed entries and keeps the well-formed ones', () => {
    expect(
      readAgentCliUpdateCheckReply({
        updates: [
          offer,
          { ...offer, agent: 'codex', latestVersion: 'latest' },
          { ...offer, agent: 'opencode', installedVersion: '' },
          { ...offer, agent: 'not-an-agent' },
          null
        ],
        current: 'claude',
        verifiedVersions: { claude: 'garbage', codex: '2.0.0', nope: '1.0.0' }
      })
    ).toEqual({
      updates: [offer],
      current: [],
      verifiedVersions: { codex: '2.0.0' },
      disabled: false
    })
    expect(readAgentCliUpdateCheckReply({ updates: [], current: ['claude', 7] })).toMatchObject({
      current: ['claude']
    })
    expect(readAgentCliUpdateCheckReply({ updates: 'none' })).toBeNull()
    expect(readAgentCliUpdateCheckReply(null)).toBeNull()
  })

  it('does not verify against a malformed target', () => {
    const malformed: AgentCliUpdateRun = { ...lost, targetVersion: 'latest' }
    const host: AgentCliUpdateHost = { updates: [], runs: { claude: malformed } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      {
        initialRuns: host.runs,
        verify: ['claude'],
        reconciles: ['claude'],
        verifies: true,
        sentAt: 2
      },
      reply({ verifiedVersions: { claude: '2.0.0' } }),
      5
    )

    expect(next.runs.claude).toBe(malformed)
    expect(agentCliUpdatePastFailedAttempt(malformed, offer)).toBe(false)
  })

  it.each([
    { version: '1.9.0', settled: 'failed' },
    { version: '2.0.0', settled: 'verified' },
    { version: '2.1.0', settled: 'verified' }
  ])('compares a verified $version with the 2.0.0 target', ({ version, settled }) => {
    const host: AgentCliUpdateHost = { updates: [offer], runs: { claude: lost } }

    const next = reconcileAgentCliUpdateCheck(
      host,
      sentAfter(host, true, true),
      reply({ updates: [offer], verifiedVersions: { claude: version } }),
      5
    )

    expect(next.runs.claude?.phase).toBe(settled)
    expect(agentCliUpdatePastFailedAttempt(lost, { ...offer, installedVersion: version })).toBe(
      settled === 'verified'
    )
  })
})
