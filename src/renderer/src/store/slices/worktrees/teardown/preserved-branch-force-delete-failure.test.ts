// Wire shapes are hardcoded: old hosts flatten codes to runtime_error, Electron IPC wraps messages.
import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import {
  compactFailureDetail,
  isolateBidi,
  PreservedBranchRendererRefusal,
  preservedBranchFailureCopy,
  preservedBranchFailureTitle,
  toPreservedBranchForceDeleteFailure
} from './preserved-branch-force-delete-failure'

const BRANCH = 'feature/x'
const IPC = "Error invoking remote method 'worktrees:forceDeletePreservedBranch': Error: "
const S2_WRAPPER_SELECTOR =
  "Workspace identity is ambiguous across hosts: id:repo::/tmp/Error occurred in handler for 'x': y. Retry with an explicit host."

function rpc(code: string, message: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({ id: '1', ok: false, error: { code, message } })
}

function classify(err: unknown): string | null {
  return toPreservedBranchForceDeleteFailure(err, BRANCH).refusalCode
}

describe('toPreservedBranchForceDeleteFailure', () => {
  it.each([
    ['old host flattened token', rpc('runtime_error', 'repo_not_found'), 'project_unavailable'],
    ['passthrough code', rpc('runtime_unavailable', 'runtime_unavailable'), 'runtime_unavailable'],
    [
      'RPC English',
      rpc('runtime_error', `Local branch "${BRANCH}" is checked out in another worktree.`),
      'branch_checked_out'
    ],
    ['suffix is not a token', rpc('runtime_error', 'Host said: runtime_unavailable'), null],
    ['specific code beats its message', rpc('timeout', 'repo_not_found'), null],
    [
      'outermost specific code stops the cause walk',
      Object.assign(new Error('refused'), { code: 'forbidden', cause: { code: 'repo_not_found' } }),
      null
    ],
    [
      'generic wrapper defers to its cause',
      Object.assign(new Error('x'), { code: 'runtime_error', cause: { code: 'repo_not_found' } }),
      'project_unavailable'
    ],
    [
      'IPC-wrapped English',
      new Error(
        `${IPC}Local branch "${BRANCH}" changed after the workspace was deleted. Review it before deleting it.`
      ),
      'branch_moved'
    ],
    ['IPC empty repo id', new Error(`${IPC}Repo not found: `), 'project_unavailable'],
    [
      'S14 stays unknown',
      new Error('Workspace identity is ambiguous across hosts. Refresh projects and try again.'),
      null
    ],
    [
      'S13 text without its renderer sentinel',
      new Error(
        `Multiple preserved branch cleanups are pending for "${BRANCH}"; specify the host.`
      ),
      null
    ],
    [
      'S13 sentinel',
      new PreservedBranchRendererRefusal('host_multiple_pending', 'any text'),
      'host_multiple_pending'
    ]
  ])('%s', (_name, err, expected) => {
    expect(classify(err)).toBe(expected)
  })

  it('strips only a leading Electron wrapper, keeping wrapper-like selector text intact', () => {
    const failure = toPreservedBranchForceDeleteFailure(
      new Error(`${IPC}${S2_WRAPPER_SELECTOR}`),
      BRANCH
    )
    expect(failure.refusalCode).toBe('host_ambiguous')
    expect(failure.detail).toBe(S2_WRAPPER_SELECTOR)
  })

  it('leaves RPC host text unwrapped', () => {
    const message = `${IPC}repo_not_found`
    const failure = toPreservedBranchForceDeleteFailure(rpc('runtime_error', message), BRANCH)
    expect(failure).toEqual({ ok: false, error: message, detail: message, refusalCode: null })
  })

  it('reads non-Error throws as text', () => {
    expect(toPreservedBranchForceDeleteFailure('a\nb', BRANCH)).toEqual({
      ok: false,
      error: 'a\nb',
      detail: 'a\nb',
      refusalCode: null
    })
  })
})

describe('compactFailureDetail', () => {
  it('shows the first non-empty line and keeps the full text for hover', () => {
    expect(compactFailureDetail('\n  fatal: cannot lock ref\u2028hint: retry')).toEqual({
      reason: 'fatal: cannot lock ref',
      fullText: 'fatal: cannot lock ref\nhint: retry'
    })
  })

  it('never renders blank', () => {
    expect(compactFailureDetail(' \r\n\u0085 ')).toEqual({ reason: 'Failed to delete branch' })
  })

  it('caps by code point without splitting a surrogate pair', () => {
    const { reason } = compactFailureDetail('\u{1F600}'.repeat(250))
    expect(Array.from(reason)).toHaveLength(201)
    expect(reason).toBe(`${'\u{1F600}'.repeat(200)}\u2026`)
  })

  it('drops bidi controls from host text', () => {
    expect(compactFailureDetail('a\u202Eb\u2066c').reason).toBe('abc')
  })
})

describe('display isolation', () => {
  it('cannot be escaped by an embedded PDI and override', () => {
    expect(isolateBidi('a\u2069\u202Eb')).toBe('\u2068ab\u2069')
    const title = preservedBranchFailureTitle(
      { kind: 'reason', reason: 'Invalid branch name.' },
      'a\u2069\u202Eb'
    )
    expect(title).toBe('Couldn\'t delete "\u2068ab\u2069"')
  })

  it('renders S13 standalone, uncompacted, with the branch isolated', () => {
    const failure = toPreservedBranchForceDeleteFailure(
      new PreservedBranchRendererRefusal('host_multiple_pending', 'raw'),
      'a\u202Eb'
    )
    expect(failure.error).toBe('raw')
    expect(preservedBranchFailureCopy(failure, 'a\u202Eb')).toEqual({
      kind: 'standalone',
      text: 'Multiple preserved branch cleanups are pending for "\u2068ab\u2069"; specify the host.'
    })
  })
})
