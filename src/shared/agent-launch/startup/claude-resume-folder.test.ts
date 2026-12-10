import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getFishClaudeShellFunction,
  getPosixClaudeShellFunction
} from '../../shell/launch/agents/claude-shell-function'
import {
  claudeResumeFolderPrefix,
  withClaudeResumeFolderEnv,
  type ClaudeResumeFolder
} from './claude-resume-folder'

function resolveTool(name: string): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
  const resolved = result.status === 0 ? result.stdout.trim() : ''
  return resolved.startsWith('/') ? resolved : null
}

// Orca defines the claude function in bash, zsh and fish. sh, dash and ksh run the binary, so a
// System default resume there takes the selection, as without the prefix.
const shells = [
  ...['bash', 'zsh'].map((name) => ({ name, fn: getPosixClaudeShellFunction() })),
  { name: 'fish', fn: getFishClaudeShellFunction() },
  ...['sh', 'dash', 'ksh'].map((name) => ({ name, fn: '' }))
].map((shell) => ({ ...shell, path: resolveTool(shell.name) }))

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('withClaudeResumeFolderEnv', () => {
  const env = { CLAUDE_CONFIG_DIR: '/selected', ORCA_CLAUDE_USER_CONFIG_DIR: '/own' }

  it('gives claude the folder its own prefix names', () => {
    expect(
      withClaudeResumeFolderEnv(
        env,
        "CLAUDE_CONFIG_DIR='/claude a' claude '--resume' 's-1'",
        'posix'
      )
    ).toMatchObject({ CLAUDE_CONFIG_DIR: '/claude a' })
    expect(
      withClaudeResumeFolderEnv(env, "ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude '-c'", 'posix')
    ).toMatchObject({ CLAUDE_CONFIG_DIR: '/own' })
  })

  it('leaves a folder the shell would expand to the shell', () => {
    for (const command of [
      'CLAUDE_CONFIG_DIR=~/.claude-work claude',
      'CLAUDE_CONFIG_DIR="$HOME/x" claude',
      'ORCA_CLAUDE_PROFILE_POINTER=/tmp/pointer claude'
    ]) {
      expect(withClaudeResumeFolderEnv(env, command, 'posix')).toBe(env)
    }
  })
})

describe('claudeResumeFolderPrefix', () => {
  it('assigns only in a POSIX-quoted line typed by a shell known to take it', () => {
    const folder: ClaudeResumeFolder = { kind: 'config-dir', configDir: '/claude-a' }
    for (const shell of ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']) {
      expect(claudeResumeFolderPrefix(folder, 'posix', shell)).toBe(
        "CLAUDE_CONFIG_DIR='/claude-a' "
      )
    }
    for (const shell of ['csh', 'tcsh', 'pwsh', 'xonsh', 'elvish', 'nu', undefined]) {
      expect(claudeResumeFolderPrefix(folder, 'posix', shell)).toBe('')
    }
    expect(claudeResumeFolderPrefix(folder, 'powershell', 'bash')).toBe('')
    expect(claudeResumeFolderPrefix(folder, 'cmd', 'bash')).toBe('')
    expect(claudeResumeFolderPrefix(undefined, 'posix', 'bash')).toBe('')
  })

  // A pane's shell env is the selected account's, as main builds it: pointer, folder and marker.
  describe.each(shells)('in $name', ({ name, path, fn }) => {
    it.skipIf(!path)(
      'resumes in the owning folder, then a fresh claude follows the selection',
      () => {
        const root = mkdtempSync(join(tmpdir(), 'orca-claude-resume-folder-'))
        roots.push(root)
        const bin = join(root, 'bin')
        mkdirSync(bin)
        for (const tool of ['cat', 'env', 'mkdir']) {
          symlinkSync(resolveTool(tool)!, join(bin, tool))
        }
        writeFileSync(
          join(bin, 'claude'),
          '#!/bin/sh\nprintf "%s %s\\n" "${CLAUDE_CONFIG_DIR-<unset>}" "$*"\n'
        )
        chmodSync(join(bin, 'claude'), 0o755)
        const [homeA, homeB, homeC] = ['a', 'b', 'c'].map((name) => join(root, `claude-${name}`))
        const pointer = join(root, 'selected-host')
        writeFileSync(pointer, homeB)
        const script = [
          fn,
          `${claudeResumeFolderPrefix({ kind: 'config-dir', configDir: homeA }, 'posix', name)}claude --resume s-a`,
          `${claudeResumeFolderPrefix({ kind: 'system-default' }, 'posix', name)}claude --resume s-d`,
          'claude',
          `printf '%s' '${homeC}' > '${pointer}'`,
          'claude'
        ].join('\n')
        const run = spawnSync(path!, ['-c', script], {
          env: {
            HOME: root,
            PATH: bin,
            ORCA_CLAUDE_PROFILE_POINTER: pointer,
            CLAUDE_CONFIG_DIR: homeB,
            ORCA_CLAUDE_INJECTED_CONFIG_DIR: homeB
          },
          encoding: 'utf8'
        })
        expect(run.stderr).toBe('')
        // Without the function the pane's folder stays the selection's, even after the pointer moves.
        expect(run.stdout.split('\n')).toEqual([
          `${homeA} --resume s-a`,
          `${fn ? '<unset>' : homeB} --resume s-d`,
          `${homeB} `,
          `${fn ? homeC : homeB} `,
          ''
        ])
      }
    )
  })
})
