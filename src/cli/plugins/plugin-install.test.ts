import { afterEach, describe, expect, it, vi } from 'vitest'
import { cliErrorExitCode } from '../output/cli-exit-code'
import { reportCliError } from '../output/cli-error'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { PLUGIN_INSTALL_HANDLERS } from './plugin-install'

const UPDATED = {
  status: 'updated',
  pluginKey: 'acme.good',
  version: '1.1.0',
  previousVersion: '1.0.0',
  approval: 'kept',
  source: {
    kind: 'git',
    official: false,
    publisher: 'acme',
    repository: 'github.com/acme/good',
    url: 'https://github.com/acme/good.git',
    ref: 'v1.1.0',
    commit: 'd'.repeat(40),
    path: null,
    catalog: null
  }
}
const UP_TO_DATE = {
  status: 'up-to-date',
  pluginKey: 'acme.same',
  version: '2.0.0',
  reason: 'No version newer than 2.0.0.'
}
const PINNED = { status: 'pinned', pluginKey: 'acme.pin', version: '3.0.0', reason: 'Pinned.' }
const FAILED = { pluginKey: 'acme.bad', code: 'git_auth_failed', message: 'auth\ndetail' }
const TWICE = {
  pluginKey: 'acme.twice',
  code: 'plugin_install_failed',
  message: 'acme.twice is installed from a catalog registered under more than one spelling.',
  reason: 'plugin_catalog_registered_twice',
  nextSteps: ['On this Orca host, keep cat-1 and remove cat-2.'],
  recoveryCommands: [['plugin', 'catalog', 'rm', 'cat-2']]
}
const TWICE_STEPS = [
  'acme.twice: On this Orca host, keep cat-1 and remove cat-2.',
  'acme.twice: Run: orca plugin catalog rm cat-2'
]

function runUpdate(
  call: () => Promise<unknown>,
  target: string[],
  selector: [string, string] | null = null
) {
  const flags = new Map<string, string | boolean>(
    target[0] === '--all' ? [['all', true]] : [['plugin', target[0]]]
  )
  if (selector) {
    flags.set(selector[0], selector[1])
  }
  return PLUGIN_INSTALL_HANDLERS['plugin update']({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: plugin update uses only client.call, supplied here.
    client: { call } as never,
    cwd: '/',
    json: false,
    rawArgs: ['plugin', 'update', ...target, ...(selector ? [`--${selector[0]}`, selector[1]] : [])]
  }).then(
    () => null,
    (failure: unknown) => failure
  )
}

function updateAll(call: () => Promise<unknown>, selector: [string, string] | null = null) {
  return runUpdate(call, ['--all'], selector)
}

function rpcFailure(code: string, message: string, data: Record<string, unknown>) {
  return async () => {
    throw new RuntimeRpcFailureError({
      id: '1',
      ok: false,
      error: { code, message, data },
      _meta: { runtimeId: 'runtime' }
    })
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca plugin update --all', () => {
  it('fails with every outcome row and the failed plugins when an update failed', async () => {
    const result = {
      updates: [UPDATED, UP_TO_DATE, PINNED],
      approvals: [],
      failed: [FAILED, TWICE]
    }
    const error = await updateAll(async () => ({ result }))

    expect(error).toBeInstanceOf(RuntimeClientError)
    if (!(error instanceof RuntimeClientError)) {
      return
    }
    expect(cliErrorExitCode(error, ['plugin', 'update'])).toBe(1)
    expect(error.message).toContain('Updated acme.good 1.1.0 (was 1.0.0)')
    expect(error.message).toContain('Source: github.com/acme/good (v1.1.0)')
    expect(error.message).toContain('acme.same 2.0.0 is up-to-date: No version newer than 2.0.0.')
    expect(error.message).toContain('acme.pin 3.0.0 is pinned: Pinned.')
    expect(error.message).toContain(
      `2 plugin update(s) failed:\n- acme.bad: auth\n  detail\n- acme.twice: ${TWICE.message}`
    )

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(error, true, { commandPath: ['plugin', 'update'] })
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      error: {
        code: 'plugin_install_failed',
        data: {
          updates: result.updates,
          failed: [FAILED, TWICE],
          nextSteps: [
            'To retry acme.bad and see how to fix it, run: orca plugin update acme.bad',
            ...TWICE_STEPS
          ]
        }
      }
    })
  })

  it('lists failed plugins under the approval request, failure step first', async () => {
    const approvals = [{ pluginKey: 'acme.wants', approvalFingerprint: 'ap1-x' }]
    const error = await updateAll(async () => {
      throw new RuntimeRpcFailureError({
        id: '1',
        ok: false,
        error: {
          code: 'approval_required',
          message: '1 plugin update(s) need approval before they install:',
          data: {
            updates: [UPDATED],
            approvals,
            failed: [FAILED, TWICE],
            nextSteps: ['Confirm with your user first.', 'To approve acme.wants, run: host form']
          }
        },
        _meta: { runtimeId: 'runtime' }
      })
    })

    expect(error).toBeInstanceOf(RuntimeClientError)
    if (!(error instanceof RuntimeClientError)) {
      return
    }
    expect(cliErrorExitCode(error, ['plugin', 'update'])).toBe(3)
    expect(error.message).toContain(
      `2 plugin update(s) failed:\n- acme.bad: auth\n  detail\n- acme.twice: ${TWICE.message}`
    )
    expect(error.data).toMatchObject({
      approvals,
      failed: [FAILED, TWICE],
      nextSteps: [
        'To retry acme.bad and see how to fix it, run: orca plugin update acme.bad',
        ...TWICE_STEPS,
        'Confirm with your user first.',
        'To approve acme.wants, run: orca plugin update acme.wants --approve ap1-x'
      ]
    })
  })

  it('prints every row when nothing failed', async () => {
    const result = { updates: [UPDATED, PINNED], approvals: [], failed: [] }
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)

    expect(await updateAll(async () => ({ result }))).toBeNull()
    expect(String(write.mock.calls[0]?.[0])).toContain('acme.pin 3.0.0 is pinned: Pinned.')
  })

  it('aims every recovery and retry command at the host this run reached', async () => {
    const result = { updates: [], approvals: [], failed: [FAILED, TWICE] }
    const error = await updateAll(async () => ({ result }), ['environment', 'build-box'])

    expect(error).toMatchObject({
      data: {
        nextSteps: [
          'To retry acme.bad and see how to fix it, run: orca plugin update acme.bad --environment build-box',
          'acme.twice: On this Orca host, keep cat-1 and remove cat-2.',
          'acme.twice: Run: orca plugin catalog rm cat-2 --environment build-box'
        ]
      }
    })
  })

  it('never echoes a pairing code into a retry, approve or recovery command', async () => {
    const error = await updateAll(
      rpcFailure('approval_required', '1 plugin update(s) need approval before they install:', {
        updates: [],
        approvals: [{ pluginKey: 'acme.wants', approvalFingerprint: 'ap1-x' }],
        failed: [FAILED, TWICE],
        nextSteps: []
      }),
      ['pairing-code', 'SECRET-CODE']
    )

    expect(JSON.stringify(error instanceof RuntimeClientError ? error.data : error)).not.toContain(
      'SECRET-CODE'
    )
    expect(error).toMatchObject({
      data: {
        nextSteps: [
          'To retry acme.bad and see how to fix it, run: orca plugin update acme.bad --pairing-code <same code>',
          'acme.twice: On this Orca host, keep cat-1 and remove cat-2.',
          'acme.twice: Run: orca plugin catalog rm cat-2 --pairing-code <same code>',
          'To approve acme.wants, run: orca plugin update acme.wants --pairing-code <same code> --approve ap1-x'
        ]
      }
    })
  })
})

describe('orca plugin update <plugin>', () => {
  it('aims the recovery commands at the host this run reached', async () => {
    const { pluginKey: _key, code, message, ...data } = TWICE
    const error = await runUpdate(
      rpcFailure(code, message, data),
      ['acme.twice'],
      ['environment', 'build-box']
    )

    expect(error).toMatchObject({
      code: 'plugin_install_failed',
      data: {
        reason: 'plugin_catalog_registered_twice',
        nextSteps: [
          'On this Orca host, keep cat-1 and remove cat-2.',
          'Run: orca plugin catalog rm cat-2 --environment build-box'
        ]
      }
    })
  })
})
