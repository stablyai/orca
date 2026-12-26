import { describe, expect, it } from 'vitest'
import { codexArgsMcpServerNames, codexStructuredLaunchArgs } from './codex-structured-launch-args'

describe('codexStructuredLaunchArgs', () => {
  it('drops --full-auto alongside other permission switches so native chat opens', () => {
    expect(codexStructuredLaunchArgs(['--full-auto', '-m', 'gpt-5'])).toEqual(['-m', 'gpt-5'])
    expect(codexStructuredLaunchArgs(['--full-auto', '--yolo', '--search'])).toEqual(['--search'])
  })

  it('drops terminal-only --cloud and --env options so native chat opens', () => {
    expect(codexStructuredLaunchArgs(['--cloud', '-m', 'gpt-5'])).toEqual(['-m', 'gpt-5'])
    expect(codexStructuredLaunchArgs(['--cloud', '--env', 'env-123', '--search'])).toEqual([
      '--search'
    ])
    expect(codexStructuredLaunchArgs(['--env=env-123', '--cloud', '-m', 'o3'])).toEqual([
      '-m',
      'o3'
    ])
  })

  it('drops a permission override in every spelling Codex accepts for -c/--config', () => {
    expect(
      codexStructuredLaunchArgs([
        '-c',
        'approval_policy="never"',
        '-csandbox_mode=danger-full-access',
        '-c=approvals_reviewer=user',
        '--config',
        'sandbox_workspace_write.network_access=true',
        '--config=approval_policy=never',
        '-c=model="o3"'
      ])
    ).toEqual(['-c=model="o3"'])
  })

  it('refuses a --remote or --env with no value rather than swallowing the next option', () => {
    for (const tokens of [
      ['--remote', '--search'],
      ['--remote'],
      ['--remote-auth-token-env', '-m', 'o3'],
      ['--env', '--search'],
      ['--env'],
      ['--env', '-m', 'o3'],
      ['--env=']
    ]) {
      expect(() => codexStructuredLaunchArgs(tokens)).toThrow(
        expect.objectContaining({
          argumentProblem: expect.objectContaining({
            option: tokens[0].split('=', 1)[0],
            problem: 'missingValue'
          })
        })
      )
    }
  })
})

describe('codexArgsMcpServerNames', () => {
  it('names each server a -c/--config override sets as Codex does, keys raw, and stops at --', () => {
    expect(
      codexArgsMcpServerNames([
        '--config=mcp_servers={docs={url="https://docs.example/mcp"},db={command="pg"}}',
        '-cmcp_servers."my server".url="https://x.example/mcp"',
        '-c=mcp_servers.short.command="s"',
        '--config',
        'model="o3"',
        '--search',
        '--',
        '-c',
        'mcp_servers.after.command="x"'
      ])
    ).toEqual(['docs', 'db', '"my server"', 'short'])
  })

  it('forgets the names a later whole mcp_servers table replaces', () => {
    expect(
      codexArgsMcpServerNames(['-c', 'mcp_servers.docs.command="x"', '-c', 'mcp_servers={}'])
    ).toEqual([])
    expect(
      codexArgsMcpServerNames([
        '-c',
        'mcp_servers.docs.command="x"',
        '-c',
        'mcp_servers=none',
        '-c',
        'mcp_servers.db.command="y"'
      ])
    ).toEqual(['db'])
  })
})
