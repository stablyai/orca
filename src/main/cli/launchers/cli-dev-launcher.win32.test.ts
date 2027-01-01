import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { describe, expect, it } from 'vitest'
import { buildWindowsDevLauncher, buildWindowsForwarder } from './cli-dev-launcher'

describe.skipIf(process.platform !== 'win32')('Windows CLI batch launchers', () => {
  it('preserves percent/bang paths, delayed-expansion callers, and quoted NODE_OPTIONS without cmd injection', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-win-launcher-'))
    try {
      const targetDir = join(root, '100% %USERNAME% app!USER! (a&b)')
      await mkdir(targetDir, { recursive: true })
      const entry = join(targetDir, 'entry.cjs')
      await writeFile(
        entry,
        `const exitCode = Number(process.env.ORCA_TEST_EXIT_CODE || '0')
process.stdout.write(JSON.stringify({
  userData: process.env.ORCA_USER_DATA_PATH,
  appExec: process.env.ORCA_APP_EXECUTABLE,
  needsRoot: process.env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT,
  stashedOpt: process.env.ORCA_NODE_OPTIONS ?? null,
  stashedRepl: process.env.ORCA_NODE_REPL_EXTERNAL_MODULE ?? null,
  liveOpt: process.env.NODE_OPTIONS ?? null,
  liveRepl: process.env.NODE_REPL_EXTERNAL_MODULE ?? null,
  argv: process.argv.slice(2)
}))
process.exit(exitCode)
`,
        'utf8'
      )

      const devLauncher = join(targetDir, 'orca-dev.cmd')
      await writeFile(
        devLauncher,
        buildWindowsDevLauncher(process.execPath, entry, targetDir),
        'utf8'
      )
      const forwarder = join(root, 'orca.cmd')
      await writeFile(forwarder, buildWindowsForwarder(devLauncher), 'utf8')

      const nodeOptions = '" & echo CMD_INJECTED_MARKER & " --require="C:\\a&b\\p.js" !USER! %TEMP%'
      const nodeRepl = 'C:\\a&b\\"c"!USER!%TEMP%'
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        USER: 'EXPANDED',
        NODE_OPTIONS: nodeOptions,
        NODE_REPL_EXTERNAL_MODULE: nodeRepl
      }
      delete env.ORCA_APP_EXECUTABLE
      delete env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT

      // Caller with DelayedExpansion enabled (/v:on) exercises DisableDelayedExpansion in both scripts.
      const vOnResult = spawnSync('cmd.exe', ['/d', '/v:on', '/c', forwarder, 'plain'], {
        encoding: 'utf8',
        env
      })
      expect(vOnResult.status, vOnResult.stderr).toBe(0)
      expect(vOnResult.stderr).toBe('')
      expect(JSON.parse(vOnResult.stdout)).toEqual({
        userData: targetDir,
        appExec: process.execPath,
        needsRoot: '1',
        stashedOpt: nodeOptions,
        stashedRepl: nodeRepl,
        liveOpt: null,
        liveRepl: null,
        argv: ['plain']
      })

      // Direct process-host launch verifies %* args keep ! and % intact and non-zero exit codes propagate.
      const exitResult = await runProcess({
        program: forwarder,
        args: ['arg!USER!', '100%'],
        env: { ...env, ORCA_TEST_EXIT_CODE: '42' }
      })
      expect(exitResult.code, exitResult.stderr).toBe(42)
      expect(JSON.parse(exitResult.stdout)).toMatchObject({
        userData: targetDir,
        stashedOpt: nodeOptions,
        stashedRepl: nodeRepl,
        liveOpt: null,
        liveRepl: null,
        argv: ['arg!USER!', '100%']
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('switches to UTF-8 and restores the caller code page for non-ASCII paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-win-utf8-'))
    try {
      const targetDir = join(root, '开源贡献 Jörg 100% !USER! (a&b)')
      await mkdir(targetDir, { recursive: true })
      const entry = join(targetDir, 'entry.cjs')
      await writeFile(
        entry,
        `process.stdout.write(JSON.stringify({
  userData: process.env.ORCA_USER_DATA_PATH,
  leaked: process.env.ORCA_RESTORE_CODE_PAGE ?? null,
  argv: process.argv.slice(2)
}))
process.exit(42)
`,
        'utf8'
      )

      const devLauncher = join(targetDir, 'orca-dev.cmd')
      await writeFile(
        devLauncher,
        buildWindowsDevLauncher(process.execPath, entry, targetDir),
        'utf8'
      )
      const forwarder = join(root, 'orca.cmd')
      await writeFile(forwarder, buildWindowsForwarder(devLauncher), 'utf8')
      // Decoy in cwd verifies the launcher invokes System32 chcp.com instead of bare chcp (CWE-426).
      await writeFile(join(root, 'chcp.cmd'), '@echo CWD_CHCP_HIJACKED\r\n@exit /b 99\r\n', 'utf8')

      const result = spawnSync(
        'cmd.exe',
        [
          '/d',
          '/v:on',
          '/c',
          `""%SystemRoot%\\System32\\chcp.com" 437 >nul & call "${forwarder}" "arg!USER!" "100%" & set "E=!errorlevel!" & echo. & echo AFTER_EXIT=!E! & "%SystemRoot%\\System32\\chcp.com""`
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            USER: 'EXPANDED',
            ORCA_RESTORE_CODE_PAGE: '" & echo CMD_INJECTED_MARKER & "'
          },
          windowsHide: true,
          windowsVerbatimArguments: true
        }
      )
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain('CMD_INJECTED_MARKER')
      expect(result.stdout).not.toContain('CWD_CHCP_HIJACKED')
      const [payloadLine, ...rest] = result.stdout.split(/\r?\n/)
      expect(JSON.parse(payloadLine!)).toEqual({
        userData: targetDir,
        leaked: null,
        argv: ['argEXPANDED', '100%']
      })
      const trailer = rest.join('\n')
      expect(trailer).toMatch(/AFTER_EXIT=42\b/)
      expect(trailer).toMatch(/:\s*437\b/)

      // Forwarding to a native .exe at a non-ASCII path must also switch to UTF-8 and restore the caller code page.
      const nativeTarget = join(targetDir, 'orca-native.exe')
      await copyFile(process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe', nativeTarget)
      const nativeForwarder = join(root, 'orca-native.cmd')
      await writeFile(nativeForwarder, buildWindowsForwarder(nativeTarget), 'utf8')
      const nativeResult = spawnSync(
        'cmd.exe',
        [
          '/d',
          '/v:on',
          '/c',
          `""%SystemRoot%\\System32\\chcp.com" 437 >nul & call "${nativeForwarder}" /d /c "echo NATIVE_OK & exit /b 7" & set "E=!errorlevel!" & echo AFTER_EXIT=!E! & "%SystemRoot%\\System32\\chcp.com""`
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            ORCA_CODE_PAGE: '" & echo CMD_INJECTED_MARKER & "'
          },
          windowsHide: true,
          windowsVerbatimArguments: true
        }
      )
      expect(nativeResult.stderr).toBe('')
      expect(nativeResult.stdout).not.toContain('CMD_INJECTED_MARKER')
      expect(nativeResult.stdout).not.toContain('CWD_CHCP_HIJACKED')
      expect(nativeResult.stdout).toContain('NATIVE_OK')
      expect(nativeResult.stdout).toMatch(/AFTER_EXIT=7\b/)
      expect(nativeResult.stdout).toMatch(/:\s*437\b/)

      // Inherited ERRORLEVEL=0 must not mask the real exit code in either batch or native forwarders.
      const inheritedBatch = spawnSync('cmd.exe', ['/d', '/c', forwarder, 'plain'], {
        encoding: 'utf8',
        env: { ...process.env, ERRORLEVEL: '0' },
        windowsHide: true
      })
      expect(inheritedBatch.status).toBe(42)

      const inheritedNative = spawnSync(
        'cmd.exe',
        ['/d', '/c', nativeForwarder, '/d', '/c', 'exit /b 7'],
        {
          encoding: 'utf8',
          env: { ...process.env, ERRORLEVEL: '0' },
          windowsHide: true
        }
      )
      expect(inheritedNative.status).toBe(7)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
