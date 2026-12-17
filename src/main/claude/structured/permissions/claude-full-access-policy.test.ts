import { describe, expect, it, vi } from 'vitest'
import { createClaudeFullAccessPolicy } from './claude-full-access-policy'
import { ClaudePromptRegistry } from './claude-prompt-registry'
import { claudeLaunchPermissions } from './claude-structured-inbound-control'

const status = (mode: string): string =>
  `${JSON.stringify({ type: 'system', subtype: 'status', session_id: 's1', permissionMode: mode })}\n`
const request = (id: string): string =>
  `${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool' } })}\n`

const opened = (mode: string): string =>
  `${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'init', response: { current_permission_mode: mode } } })}\n`

const EVENTS = [
  'pick-ask',
  'pick-full',
  'report-ask',
  'report-full',
  'report-plan',
  'request'
] as const
type Event = (typeof EVENTS)[number]

function* interleavings(length: number): Generator<Event[]> {
  if (length === 0) {
    yield []
    return
  }
  for (const rest of interleavings(length - 1)) {
    for (const event of EVENTS) {
      yield [...rest, event]
    }
  }
}

describe('live Full access policy', () => {
  it('auto-approves only where the latest pick is Full access and Claude runs it, or Plan entered from it, in any interleaving', () => {
    for (const live of [false, true]) {
      for (const events of interleavings(6)) {
        const policy = createClaudeFullAccessPolicy('s1', live)
        // A Full access launch is that pick, and its process runs Full access until it reports;
        // a live policy starts at a kept agent's pick, before which Claude's mode is unknown.
        let pickedFull = !live
        let reported: 'full' | 'ask' | 'plan' | undefined
        let beforePlan: 'full' | 'ask' | undefined
        // Plan keeps the mode it was entered from; before any report only a launch runs Full access.
        const claudeFull = (): boolean =>
          reported === undefined ? !live : (reported === 'plan' ? beforePlan : reported) === 'full'
        const stamped = new Map<string, boolean>()
        events.forEach((event, index) => {
          if (event === 'pick-ask' || event === 'pick-full') {
            pickedFull = event === 'pick-full'
            policy.picked(pickedFull)
            if (!pickedFull) {
              stamped.forEach((_, id) => stamped.set(id, false))
            }
          } else if (event === 'request') {
            stamped.set(`r${index}`, pickedFull && claudeFull())
            policy.observe(request(`r${index}`))
          } else {
            reported = event === 'report-full' ? 'full' : event === 'report-ask' ? 'ask' : 'plan'
            beforePlan = reported === 'plan' ? beforePlan : reported
            const wire = { full: 'bypassPermissions', ask: 'default', plan: 'plan' } as const
            policy.observe(status(wire[reported]))
          }
        })
        policy.observe(request('after'))
        stamped.set('after', pickedFull && claudeFull())
        for (const [id, allowed] of stamped) {
          expect(policy.allows(id), `${live ? 'live' : 'launch'} ${events.join(',')} ${id}`).toBe(
            pickedFull && allowed
          )
        }
      }
    }
  })

  it('keeps Full access in a Plan set before the first turn only when Claude opened in it', () => {
    for (const [launch, keeps] of [
      ['bypassPermissions', true],
      ['default', false]
    ] as const) {
      const policy = createClaudeFullAccessPolicy('s1')
      policy.observe(opened(launch) + status('plan') + request('in-plan'))
      expect(policy.allows('in-plan'), launch).toBe(keeps)
    }
  })

  it('stops carrying Full access into Plan once Orca learns Claude refuses bypass', () => {
    let refused = false
    const policy = createClaudeFullAccessPolicy('s1', false, () => refused)
    policy.observe(status('bypassPermissions') + status('plan') + request('waiting'))
    refused = true
    policy.observe(request('later') + status('bypassPermissions') + request('outside-plan'))
    expect(policy.allows('waiting')).toBe(false)
    expect(policy.allows('later')).toBe(false)
    expect(policy.allows('outside-plan')).toBe(true)
  })

  it("reads a reattached agent's waiting request under the mode Claude last confirmed", () => {
    const kept = createClaudeFullAccessPolicy('s1')
    kept.reattached()
    kept.observe(request('unknown-mode'))
    kept.observe(status('default'))
    kept.observe(status('bypassPermissions'))
    kept.observe(request('confirmed-full-access'))
    expect(kept.allows('unknown-mode')).toBe(false)
    expect(kept.allows('confirmed-full-access')).toBe(true)
  })
})

describe('Full access across an in-CLI /clear', () => {
  const OLD = '00000000-0000-4000-8000-0000000000a1'
  const NEW = '00000000-0000-4000-8000-0000000000b2'
  // The line Claude CLI 2.1.351 writes for /clear, ids replaced.
  const RESET = `{"type":"conversation_reset","new_conversation_id":"00000000-0000-4000-8000-0000000000ff","uuid":"00000000-0000-4000-8000-0000000000ff","trigger":"clear","user_message_uuid":"00000000-0000-4000-8000-0000000000ee","timestamp":"2026-12-17T03:14:24.094Z","session_id":"${OLD}"}\n`
  const report = (subtype: 'init' | 'status', id: string, mode?: string): string =>
    `${JSON.stringify({ type: 'system', subtype, session_id: id, ...(mode ? { permissionMode: mode } : {}) })}\n`
  const launched = () => {
    const policy = createClaudeFullAccessPolicy(OLD)
    policy.observe(report('status', OLD, 'bypassPermissions'))
    return policy
  }

  it('suspends between the reset and its successor init, then follows the successor', () => {
    const policy = launched()
    policy.observe(request('before-reset') + RESET + request('after-reset'))
    policy.observe(report('init', NEW, 'bypassPermissions') + request('successor-full'))
    policy.observe(report('status', NEW, 'default') + request('successor-ask'))
    expect(policy.allows('before-reset')).toBe(true)
    expect(policy.allows('after-reset')).toBe(false)
    expect(policy.allows('successor-full')).toBe(true)
    expect(policy.allows('successor-ask')).toBe(false)
  })

  it('stays suspended after a successor init without a mode until the successor reports one', () => {
    const policy = launched()
    policy.observe(RESET + report('init', NEW) + request('no-mode'))
    policy.observe(report('status', NEW, 'bypassPermissions') + request('reported'))
    expect(policy.mode()).toBe('full-access')
    expect(policy.allows('no-mode')).toBe(false)
    expect(policy.allows('reported')).toBe(true)
  })

  it('ignores a late report from the cleared session until the successor reports', () => {
    for (const successor of [report('init', NEW), report('init', NEW, 'plan')]) {
      const policy = launched()
      policy.observe(request('before-reset') + RESET + report('status', OLD, 'bypassPermissions'))
      policy.observe(request('late') + successor + request('successor'))
      policy.observe(report('status', NEW, 'bypassPermissions') + request('reported'))
      expect(policy.allows('before-reset')).toBe(true)
      expect(policy.allows('late')).toBe(false)
      expect(policy.allows('successor')).toBe(false)
      expect(policy.allows('reported')).toBe(true)
    }
  })

  it('fails closed on a mode reported under another id when it missed the reset', () => {
    const policy = launched()
    policy.observe(` ${RESET}${report('status', NEW, 'bypassPermissions')}${request('foreign')}`)
    expect(policy.mode()).toBeNull()
    expect(policy.allows('foreign')).toBe(false)
  })

  it("starts a kept agent's live policy from the session it moved to", async () => {
    const emit = vi.fn()
    const permissions = claudeLaunchPermissions(
      { sessionId: 's1', prompts: new ClaudePromptRegistry(), emit },
      { options: {}, providerSessionId: OLD },
      () => ({ providerSessionId: NEW })
    )
    const observe = permissions.handlers.onReattach?.()
    permissions.liveFullAccess.picked(true)
    observe?.(report('status', NEW, 'bypassPermissions') + request('r1'))
    const answer = permissions.handlers.canUseTool?.(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, requestId: 'r1', toolUseID: 't1' }
    )
    // A request Full access does not cover waits on a prompt.
    expect(emit).not.toHaveBeenCalled()
    expect(await answer).toMatchObject({ behavior: 'allow' })
  })
})
