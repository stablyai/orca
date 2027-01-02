import { describe, expect, it } from 'vitest'
import {
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '#shared/orchestration/orchestration-compatibility-evidence'
import { OrchestrationRequestEvidence } from './orchestration-compatibility-envelope'

const CHAT = '55555555-5555-4555-8555-555555555555'

describe('the session a connector call names', () => {
  it('sends same-host terminal identity on browser commands without leaking secrets or WSL stamps', () => {
    const opts = { remote: false, mutation: false, requestId: undefined }
    const local = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'term-1',
      ORCA_AGENT_LAUNCH_TOKEN: 'secret-token'
    })
    expect(local.envelopeFor('browser.snapshot', opts).orchestrationCompatibilityEvidence).toEqual({
      terminalHandle: 'term-1'
    })
    expect(
      local.envelopeFor('browser.snapshot', { ...opts, remote: true })
        .orchestrationCompatibilityEvidence
    ).toBeUndefined()
    const wsl = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'win-term-1',
      ORCA_AGENT_SESSION_ID: CHAT,
      [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
      [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
      [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
    })
    expect(
      wsl.envelopeFor('browser.snapshot', opts).orchestrationCompatibilityEvidence
    ).toBeUndefined()
  })

  it('names the terminal or chat that saves an automation, so it is kept for whom that works', () => {
    const opts = { remote: false, mutation: true, requestId: undefined }
    for (const method of ['automation.create', 'automation.update', 'automation.delete']) {
      for (const [env, named] of [
        [{ ORCA_TERMINAL_HANDLE: 'term-1' }, { terminalHandle: 'term-1' }],
        [{ ORCA_AGENT_SESSION_ID: CHAT }, { agentSessionId: CHAT }]
      ] as const) {
        const evidence = new OrchestrationRequestEvidence(env)
        expect(evidence.envelopeFor(method, opts).orchestrationCompatibilityEvidence).toEqual(named)
        expect(evidence.envelopeFor(method, { ...opts, remote: true })).toEqual({})
      }
      // The host refuses a chat's id that comes with a WSL stamp.
      const wsl = new OrchestrationRequestEvidence({
        ORCA_AGENT_SESSION_ID: CHAT,
        [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
        [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
        [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
      })
      const sent = wsl.envelopeFor(method, opts).orchestrationCompatibilityEvidence
      expect(sent).toMatchObject({ host: { kind: 'wsl' } })
      expect(sent).not.toHaveProperty('agentSessionId')
    }
  })

  it('names the chat of a command a Member may not run apart, so no other check reads it', () => {
    const opts = { remote: false, mutation: true, requestId: undefined }
    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT })
    expect(evidence.envelopeFor('bots.memory.forget', opts)).toEqual({ memberCheckChat: CHAT })
    expect(evidence.envelopeFor('bots.memory.forget', { ...opts, remote: true })).toEqual({})
  })

  it('names the assistant or worker behind a change only the owner may make, a new worktree or a start in a distro', () => {
    const opts = { remote: false, mutation: true, requestId: undefined }
    for (const method of [
      'bots.update',
      'settings.update',
      'worktree.create',
      'repo.add',
      'projectHostSetup.setupExistingFolder',
      'projectHostSetup.clone',
      'automation.runNow',
      'folderWorkspace.delete',
      'worktree.rm'
    ]) {
      expect(
        new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT }).envelopeFor(method, opts)
          .orchestrationCompatibilityEvidence
      ).toEqual({ agentSessionId: CHAT })
      expect(
        new OrchestrationRequestEvidence({
          ORCA_TERMINAL_HANDLE: 'term-1',
          ORCA_PANE_KEY: 'tab:leaf'
        }).envelopeFor(method, opts).orchestrationCompatibilityEvidence
      ).toEqual({ terminalHandle: 'term-1', paneKey: 'tab:leaf' })
    }
  })

  it('forwards terminal, launch-token, chat, and WSL caller evidence on all bots.lessons.* methods locally', () => {
    const opts = { remote: false, mutation: true, requestId: undefined }
    const methods = [
      'bots.lessons.propose',
      'bots.lessons.list',
      'bots.lessons.get',
      'bots.lessons.approve',
      'bots.lessons.decline',
      'bots.lessons.update',
      'bots.lessons.withdraw'
    ]
    for (const method of methods) {
      expect(
        new OrchestrationRequestEvidence({
          ORCA_TERMINAL_HANDLE: 'term-1',
          ORCA_PANE_KEY: 'tab:leaf',
          ORCA_AGENT_LAUNCH_TOKEN: 'launch-tok'
        }).envelopeFor(method, opts).orchestrationCompatibilityEvidence
      ).toEqual({
        terminalHandle: 'term-1',
        paneKey: 'tab:leaf',
        launchToken: 'launch-tok'
      })
      expect(
        new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT }).envelopeFor(method, opts)
          .orchestrationCompatibilityEvidence
      ).toEqual({ agentSessionId: CHAT })
      expect(
        new OrchestrationRequestEvidence({
          ORCA_TERMINAL_HANDLE: 'term-1',
          ORCA_AGENT_SESSION_ID: CHAT
        }).envelopeFor(method, { ...opts, remote: true })
      ).toEqual({})
      const wslSent = new OrchestrationRequestEvidence({
        ORCA_AGENT_SESSION_ID: CHAT,
        [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
        [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
        [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
      }).envelopeFor(method, opts).orchestrationCompatibilityEvidence
      expect(wslSent).toMatchObject({ host: { kind: 'wsl' } })
      expect(wslSent).not.toHaveProperty('agentSessionId')
    }
  })
})
