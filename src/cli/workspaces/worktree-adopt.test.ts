import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { WORKTREE_HANDLERS } from './worktree'
import { WorktreeAdopt } from '../../shared/rpc-contract/workspaces/worktree-adopt-params'
import { workspacePrCopy } from '../../shared/orchestration/workspace-pr-copy'

function run() {
  const call = vi.fn(async () => ({ result: { message: 'Adopted.' } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  const ctx = {
    flags: new Map<string, string>([
      ['path', '/w/q'],
      ['parent-worktree', 'id:p::/w/p']
    ]),
    client: { call },
    json: true
  } as unknown as HandlerContext
  return { done: WORKTREE_HANDLERS['worktree adopt']!(ctx), call }
}

// The main-checkout refusal names a create command; it must be the launcher this CLI was run as.
describe('orca worktree adopt', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    ['orca-ide', 'orca-ide'],
    ['/opt/orca/bin/orca-dev', 'orca-dev'],
    ['orca', 'orca']
  ])('sends the invoking launcher %s as %s', async (configured, cli) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubEnv('ORCA_CLI_COMMAND', configured)
    const { done, call } = run()
    await done
    expect(call).toHaveBeenCalledWith('worktree.adopt', {
      path: '/w/q',
      parentWorktree: 'id:p::/w/p',
      cliCommand: cli
    })
  })

  it('sends no launcher it cannot name, leaving the runtime default', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubEnv('ORCA_CLI_COMMAND', '/tmp/some-shim')
    const { done, call } = run()
    await done
    expect(call).toHaveBeenCalledWith('worktree.adopt', {
      path: '/w/q',
      parentWorktree: 'id:p::/w/p'
    })
  })

  /** The environment the external macOS dev wrapper (config/scripts/development/launch/orca-dev.mjs)
   *  hands this CLI outside an Orca terminal: its provenance flag and profile, no configured launcher. */
  const devWrapperEnv = () => {
    vi.stubEnv('ORCA_CLI_COMMAND', '')
    vi.stubEnv('ORCA_DEV_REPO_ROOT', '')
    vi.stubEnv('ORCA_DEV_CLI_INVOCATION', '1')
    vi.stubEnv('ORCA_USER_DATA_PATH', '/Users/me/Library/Application Support/custom-profile')
  }

  it('the dev wrapper sets its provenance flag and no configured launcher', () => {
    const wrapper = readFileSync(
      join(process.cwd(), 'config/scripts/development/launch/orca-dev.mjs'),
      'utf8'
    )
    expect(wrapper).toContain("process.env.ORCA_DEV_CLI_INVOCATION = '1'")
    // It reads ORCA_CLI_COMMAND only to hand off to an Orca session's CLI; it never sets either.
    expect(wrapper).not.toMatch(/ORCA_CLI_COMMAND\s*=[^=]/)
    expect(wrapper).not.toMatch(/ORCA_DEV_REPO_ROOT\s*=[^=]/)
  })

  it('sends orca-dev from the external dev wrapper, so the refusal names orca-dev', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    devWrapperEnv()
    const { done, call } = run()
    await done
    const sent = WorktreeAdopt.parse(
      (call.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]
    )
    expect(sent).toEqual({ path: '/w/q', parentWorktree: 'id:p::/w/p', cliCommand: 'orca-dev' })
    expect(workspacePrCopy.main_checkout('/w/q', sent.cliCommand)).toContain(
      'For new changes, use orca-dev worktree create;'
    )
  })

  it.each([
    ['a configured Orca launcher', 'orca-ide', { cliCommand: 'orca-ide' }],
    ['a configured unknown shim', '/tmp/some-shim', {}]
  ])('keeps %s ahead of the dev wrapper flag', async (_name, configured, expected) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    devWrapperEnv()
    vi.stubEnv('ORCA_CLI_COMMAND', configured)
    const { done, call } = run()
    await done
    expect(call).toHaveBeenCalledWith('worktree.adopt', {
      path: '/w/q',
      parentWorktree: 'id:p::/w/p',
      ...expected
    })
  })

  it('without any launcher provenance keeps the platform default', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    devWrapperEnv()
    vi.stubEnv('ORCA_DEV_CLI_INVOCATION', '')
    const { done, call } = run()
    await done
    const cli = process.platform === 'linux' ? 'orca-ide' : 'orca'
    expect(call).toHaveBeenCalledWith('worktree.adopt', {
      path: '/w/q',
      parentWorktree: 'id:p::/w/p',
      cliCommand: cli
    })
    expect(workspacePrCopy.main_checkout('/w/q', cli)).toContain(`use ${cli} worktree create;`)
  })
})
