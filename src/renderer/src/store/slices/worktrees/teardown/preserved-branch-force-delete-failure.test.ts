// Wire shapes are hardcoded: old hosts flatten codes to runtime_error, Electron IPC wraps messages.
import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import {
  isolateBidi,
  PreservedBranchRendererRefusal,
  preservedBranchFailureCopy,
  preservedBranchFailureTitle,
  toPreservedBranchForceDeleteFailure,
  type PreservedBranchFailureCopy
} from './preserved-branch-force-delete-failure'

const BRANCH = 'feature/x'
const IPC = "Error invoking remote method 'worktrees:forceDeletePreservedBranch': Error: "
const S2_WRAPPER_SELECTOR =
  "Workspace identity is ambiguous across hosts: id:repo::/tmp/Error occurred in handler for 'x': y. Retry with an explicit host."

function rpc(code: string, message: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({ id: '1', ok: false, error: { code, message } })
}

function ipcRejection(message: string): Error {
  return new Error(`${IPC}${message}`)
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
    expect(toPreservedBranchForceDeleteFailure(err, BRANCH).refusalCode).toBe(expected)
  })

  it('never reads a cause past the outermost specific code', () => {
    const cause = {}
    Object.defineProperty(cause, 'code', {
      get() {
        throw new Error('deep getter')
      }
    })
    const err = Object.assign(new Error('repo_not_found'), { code: 'timeout', cause })
    expect(toPreservedBranchForceDeleteFailure(err, BRANCH).refusalCode).toBeNull()
  })

  it.each([
    [
      'branch_moved',
      `Local branch "${BRANCH}" changed after the workspace was deleted. Review it before deleting it.`
    ],
    ['project_unavailable', 'Repo not found: ']
  ])('classifies %s through the local Electron IPC wrapper', (code, message) => {
    const failure = toPreservedBranchForceDeleteFailure(ipcRejection(message), BRANCH, {
      fromElectronIpc: true
    })
    expect(failure.refusalCode).toBe(code)
  })

  it('strips only a leading Electron wrapper, keeping wrapper-like selector text intact', () => {
    const failure = toPreservedBranchForceDeleteFailure(ipcRejection(S2_WRAPPER_SELECTOR), BRANCH, {
      fromElectronIpc: true
    })
    expect(failure.refusalCode).toBe('host_ambiguous')
    expect(failure.detail).toBe(S2_WRAPPER_SELECTOR)
  })

  it.each([
    ['an ordinary Error', ipcRejection('repo_not_found')],
    ['an RPC error', rpc('runtime_error', `${IPC}repo_not_found`)]
  ])('leaves wrapper-like text from %s outside the IPC path as sent', (_name, err) => {
    const message = `${IPC}repo_not_found`
    expect(toPreservedBranchForceDeleteFailure(err, BRANCH)).toEqual({
      ok: false,
      error: message,
      detail: message,
      refusalCode: null
    })
  })

  it('keeps wrapper-like RPC text as sent even on the IPC path (web window.api is RPC)', () => {
    const message = `${IPC}repo_not_found`
    expect(
      toPreservedBranchForceDeleteFailure(rpc('runtime_error', message), BRANCH, {
        fromElectronIpc: true
      })
    ).toEqual({ ok: false, error: message, detail: message, refusalCode: null })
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

describe('preservedBranchFailureCopy', () => {
  function unknown(detail: string): PreservedBranchFailureCopy {
    return preservedBranchFailureCopy({ ok: false, error: detail, detail, refusalCode: null })
  }

  it('shows unexpected errors as one line, keeping Git text readable for Details', () => {
    expect(
      unknown('fatal: cannot lock ref\u2028hint:\n    retry\u000Blater\u000Cnow\r\n\tdone')
    ).toEqual({
      reason: 'Unexpected error.',
      detail: 'fatal: cannot lock ref\nhint:\n    retry\nlater\nnow\n\tdone'
    })
  })

  it('drops bidi and other hiding characters from Details', () => {
    expect(unknown('a\u202Eb\u2066c\u0007').detail).toBe('abc')
  })

  it('offers no Details for blank host text', () => {
    expect(unknown(' \r\n\u0085\u200B ')).toEqual({ reason: 'Unexpected error.' })
  })

  it('reads S13 as a reason without its host text', () => {
    const failure = toPreservedBranchForceDeleteFailure(
      new PreservedBranchRendererRefusal('host_multiple_pending', 'raw'),
      'a\u202Eb'
    )
    expect(failure.error).toBe('raw')
    expect(preservedBranchFailureCopy(failure)).toEqual({
      reason: 'Pending on more than one host.'
    })
  })
})

describe('display isolation', () => {
  it('cannot be escaped by an embedded PDI and override', () => {
    expect(isolateBidi('a\u2069\u202Eb')).toBe('\u2068ab\u2069')
    expect(preservedBranchFailureTitle('a\u2069\u202Eb')).toBe('Couldn\'t delete "\u2068ab\u2069"')
  })
})
