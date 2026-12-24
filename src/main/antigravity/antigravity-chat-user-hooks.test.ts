import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_EVENTS } from './hook-events'
import { getAntigravityPosixManagedCommand } from './hook-command'
import {
  rewriteAntigravityHooksJsonForHome,
  syncAntigravityUserHooks
} from './antigravity-chat-user-hooks'

vi.mock('./native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))

const { antigravityAgyNamingAccount, antigravityAgyOrcaAccount, antigravityLegacyOrcaAccount } =
  await import('./antigravity-agy-orca-home')

const folders: string[] = []
afterEach(() => {
  for (const dir of folders.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

function folder(prefix = 'agy-hooks-'): string {
  const path = mkdtempSync(join(tmpdir(), prefix))
  folders.push(path)
  return path
}

describe('syncAntigravityUserHooks', () => {
  it('copies absolute and Orca-managed hooks.json bytes verbatim into isolated and legacy chat homes', async () => {
    const home = folder()
    const legacyHome = folder()
    const user = folder()
    const configDir = join(user, '.gemini', 'config')
    mkdirSync(configDir, { recursive: true })
    const managedCommand = getAntigravityPosixManagedCommand(
      '/Users/example/.orca/agent-hooks/antigravity-hook.sh',
      ANTIGRAVITY_EVENTS[0]!
    )
    const raw = `{\n  "orca-status": {\n    "PreInvocation": [\n      { "type": "command", "command": ${JSON.stringify(managedCommand)} }\n    ]\n  },\n  "user-hooks": {\n    "enabled": true,\n    "Stop": [\n      { "type": "command", "command": "/usr/local/bin/my-hook" },\n      { "type": "command", "command": "grep -c 'foo/bar' /tmp/in" },\n      { "type": "command", "command": "python3", "args": ["-c", "a/b"] }\n    ]\n  }\n}\n`
    writeFileSync(join(configDir, 'hooks.json'), raw)

    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, USERPROFILE: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    await antigravityLegacyOrcaAccount.prepare!(
      { GEMINI_HOME: legacyHome, HOME: user, USERPROFILE: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )

    expect(readFileSync(join(home, 'config', 'hooks.json'), 'utf8')).toBe(raw)
    expect(readFileSync(join(legacyHome, 'config', 'hooks.json'), 'utf8')).toBe(raw)
  })

  it.skipIf(process.platform === 'win32')(
    'rewrites relative POSIX hook paths across Antigravity bundles, shell flags, redirections, and control keywords',
    async () => {
      const home = folder()
      const user = folder('agy hooks ')
      const configDir = join(user, '.gemini', 'config')
      mkdirSync(configDir, { recursive: true })
      const input = {
        'orca-status': {
          Stop: [{ type: 'command', command: '/usr/local/bin/orca-managed' }]
        },
        hooks: {
          enabled: true,
          Stop: [{ type: 'command', command: './bundle-named-hooks.sh' }]
        },
        'user-bundle': {
          SessionStart: [
            { type: 'command', command: './hook.sh' },
            { type: 'command', command: '../shared/hook.sh' },
            { type: 'command', command: 'scripts/hook.sh --cfg=./a.json' },
            { type: 'command', command: 'node ./hooks/a.mjs --pattern=./src' },
            { type: 'command', command: "bash -lc 'node ./nested.mjs --flag'" },
            { type: 'command', command: "pwsh -Command '& ./hook.ps1'" },
            { type: 'command', command: 'sh -c "./hook".sh' },
            { type: 'command', command: 'sh -c "$VAR && printf \'hi\\n\' && ./hook.sh>/dev/null"' },
            { type: 'command', command: 'sh -c "./hooks/$EVENT.sh"' },
            { type: 'command', command: 'if true; then scripts/cond.sh\nelse ./alt.sh; fi' },
            { type: 'command', command: "grep -c 'foo/bar' /tmp/file" },
            { type: 'command', command: "grep -q './secret' /tmp/file" },
            { type: 'command', command: "python3 -c 'a/b'" },
            { type: 'command', command: 'node --eval="1/2" ./data.txt' },
            { type: 'command', command: "perl -ne 's/a/b/g'" },
            { type: 'command', command: 'bash -s ./arg.txt' },
            { type: 'command', command: './exec-hook.sh', args: ['./arg.txt', '--out=./out.log'] },
            { type: 'command', command: 'node', args: ['./worker.mjs', './data.txt'] },
            { type: 'command', command: 'sh', args: ['-c', './hooks/$EVENT.sh'] },
            { matcher: '*', hooks: [{ type: 'command', command: './nested-matcher.sh' }] },
            { type: 'command', bash: './bash-hook.sh', powershell: './ps-hook.ps1' }
          ]
        }
      }
      writeFileSync(join(configDir, 'hooks.json'), JSON.stringify(input, null, 2))

      await syncAntigravityUserHooks(home, user, undefined, 'darwin')

      const rewritten = JSON.parse(readFileSync(join(home, 'config', 'hooks.json'), 'utf8'))
      const q = (rel: string) => `'${resolve(configDir, rel)}'`
      expect(rewritten['orca-status'].Stop[0].command).toBe('/usr/local/bin/orca-managed')
      expect(rewritten.hooks.enabled).toBe(true)
      expect(rewritten.hooks.Stop[0].command).toBe(q('./bundle-named-hooks.sh'))
      const entries = rewritten['user-bundle'].SessionStart
      expect(entries.map((entry: Record<string, unknown>) => entry.command)).toEqual([
        q('./hook.sh'),
        q('../shared/hook.sh'),
        `${q('scripts/hook.sh')} --cfg=./a.json`,
        `node ${q('./hooks/a.mjs')} --pattern=./src`,
        `bash -lc 'node '\\''${resolve(configDir, './nested.mjs')}'\\'' --flag'`,
        `pwsh -Command '& '\\''${resolve(configDir, './hook.ps1')}'\\'''`,
        `sh -c ''\\''${resolve(configDir, './hook.sh')}'\\'''`,
        `sh -c "$VAR && printf 'hi\\n' && ${q('./hook.sh')}>/dev/null"`,
        `sh -c "./hooks/$EVENT.sh"`,
        `if true; then ${q('scripts/cond.sh')}\nelse ${q('./alt.sh')}; fi`,
        `grep -c 'foo/bar' /tmp/file`,
        `grep -q './secret' /tmp/file`,
        `python3 -c 'a/b'`,
        `node --eval="1/2" ./data.txt`,
        `perl -ne 's/a/b/g'`,
        `bash -s ./arg.txt`,
        resolve(configDir, './exec-hook.sh'),
        'node',
        'sh',
        undefined,
        undefined
      ])
      expect(entries[16].args).toEqual(['./arg.txt', '--out=./out.log'])
      expect(entries[17].args).toEqual([resolve(configDir, './worker.mjs'), './data.txt'])
      expect(entries[18].args).toEqual(['-c', './hooks/$EVENT.sh'])
      expect(entries[19].hooks[0].command).toBe(q('./nested-matcher.sh'))
      expect(entries[20].bash).toBe(q('./bash-hook.sh'))
      expect(entries[20].powershell).toBe(`& ${q('./ps-hook.ps1')}`)
    }
  )

  it('preserves mixed-case Go duplicate keys, untouched formatting, numbers, and BOM via surgical edits', () => {
    const configDir = '/Users/ada/.gemini/config'
    const raw =
      '\uFEFF{\n' +
      '  "orca-status": { "Stop": [{ "command": "/abs/orca", "timeout": 1e1 }] },\n' +
      '  "hooks": { "Stop": [\n' +
      '    { "Command": "./first.sh", "command": "/abs/override", "Command": "./winner.sh" },\n' +
      '    { "Command": "./kept.sh", "command": null },\n' +
      '    { "Bash": "./first-bash.sh", "bash": "/abs/b", "Bash": "./win-bash.sh" },\n' +
      '    { "PowerShell": "./first-ps.ps1", "powershell": "/abs/p", "PowerShell": "./win-ps.ps1" },\n' +
      '    { "Command": "node", "Args": ["./old.mjs"], "args": ["./new.mjs"] },\n' +
      '    { "Hooks": [{ "command": "./nested-a.sh" }], "hooks": [{ "command": "./nested-b.sh" }] }\n' +
      '  ] }\n' +
      '}\n'

    const output = rewriteAntigravityHooksJsonForHome(
      Buffer.from(raw, 'utf8'),
      configDir,
      'darwin'
    ).toString('utf8')

    expect(output.startsWith('\uFEFF')).toBe(true)
    expect(output).toContain('"timeout": 1e1')
    expect(output).toContain(
      `{ "Command": "./first.sh", "command": "/abs/override", "Command": "${configDir}/winner.sh" }`
    )
    expect(output).toContain(`{ "Command": "${configDir}/kept.sh", "command": null }`)
    expect(output).toContain(
      `{ "Bash": "./first-bash.sh", "bash": "/abs/b", "Bash": "${configDir}/win-bash.sh" }`
    )
    expect(output).toContain(
      `{ "PowerShell": "./first-ps.ps1", "powershell": "/abs/p", "PowerShell": "${configDir}/win-ps.ps1" }`
    )
    expect(output).toContain(
      `{ "Command": "node", "Args": ["./old.mjs"], "args": ["${configDir}/new.mjs"] }`
    )
    expect(output).toContain(
      `{ "Hooks": [{ "command": "./nested-a.sh" }], "hooks": [{ "command": "${configDir}/nested-b.sh" }] }`
    )
  })

  it('resolves Windows cmd.exe, apostrophe paths, parentheses, PowerShell & operator, and exec-form cmd /c', () => {
    const configDir = 'C:\\Users\\Ada Lovelace\\.gemini\\config'
    const raw = Buffer.from(
      JSON.stringify({
        'win-bundle': {
          Stop: [
            { type: 'command', command: '.\\hook.cmd' },
            { type: 'command', command: ".\\it's.cmd --arg .\\other.cmd" },
            { type: 'command', command: 'powershell -File .\\hook.ps1 --cfg=.\\a.json' },
            { type: 'command', command: 'powershell -Command "& .\\hook.ps1"' },
            { type: 'command', command: 'pwsh -Command ".\\hook.ps1 --flag"' },
            { type: 'command', powershell: '.\\ps-only.ps1' },
            { type: 'command', powershell: '& .\\already-called.ps1' },
            { type: 'command', powershell: '$result = & .\\assigned.ps1' },
            { type: 'command', powershell: 'cmd.exe /c ".\\hook.cmd"' },
            { type: 'command', command: 'powershell -Command "Write-Host ""a&b""; .\\hook.ps1"' },
            { type: 'command', command: 'powershell -Command ".\\%DIR%\\hook.ps1"' },
            { type: 'command', command: 'cmd.exe /c "if exist .\\a.cmd (call .\\a.cmd)"' },
            { type: 'command', command: 'cmd.exe', args: ['/c', '.\\inner.cmd'] }
          ]
        }
      })
    )

    const output = JSON.parse(
      rewriteAntigravityHooksJsonForHome(raw, configDir, 'win32').toString('utf8')
    )
    const entries = output['win-bundle'].Stop
    expect(entries).toEqual([
      { type: 'command', command: '"C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.cmd"' },
      {
        type: 'command',
        command: '"C:\\Users\\Ada Lovelace\\.gemini\\config\\it\'s.cmd" --arg .\\other.cmd'
      },
      {
        type: 'command',
        command:
          'powershell -File "C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.ps1" --cfg=.\\a.json'
      },
      {
        type: 'command',
        command: `powershell -Command "& 'C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.ps1'"`
      },
      {
        type: 'command',
        command: `pwsh -Command "& 'C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.ps1' --flag"`
      },
      {
        type: 'command',
        powershell: "& 'C:\\Users\\Ada Lovelace\\.gemini\\config\\ps-only.ps1'"
      },
      {
        type: 'command',
        powershell: "& 'C:\\Users\\Ada Lovelace\\.gemini\\config\\already-called.ps1'"
      },
      {
        type: 'command',
        powershell: "$result = & 'C:\\Users\\Ada Lovelace\\.gemini\\config\\assigned.ps1'"
      },
      {
        type: 'command',
        powershell: 'cmd.exe /c "`"C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.cmd`""'
      },
      {
        type: 'command',
        command:
          'powershell -Command "Write-Host ""a&b""; & \'C:\\Users\\Ada Lovelace\\.gemini\\config\\hook.ps1\'"'
      },
      {
        type: 'command',
        command: 'powershell -Command ".\\%DIR%\\hook.ps1"'
      },
      {
        type: 'command',
        command:
          'cmd.exe /c "if exist "C:\\Users\\Ada Lovelace\\.gemini\\config\\a.cmd" (call "C:\\Users\\Ada Lovelace\\.gemini\\config\\a.cmd")"'
      },
      {
        type: 'command',
        command: 'cmd.exe',
        args: ['/c', 'C:\\Users\\Ada Lovelace\\.gemini\\config\\inner.cmd']
      }
    ])
  })

  it('preserves parent-shell interpolation, cmd if commands, and interpreter script operands', () => {
    const posixConfigWithSpaces = '/Users/ada hooks/.gemini/config'
    const posixInput = {
      'interp-bundle': {
        Stop: [
          { type: 'command', command: 'pwsh -Command "& ./hook.ps1 \'$HOOK_ARG\'"' },
          { type: 'command', command: 'pwsh -Command "& ./hook.ps1 "$HOOK_ARG' },
          { type: 'command', command: 'node --require fs ./hook.cjs ./data.txt' },
          {
            type: 'command',
            command: 'node',
            args: ['--require', 'fs', './hook.cjs', './data.txt']
          },
          { type: 'command', command: 'node -rpreload ./hook.cjs' },
          { type: 'command', command: 'python3 -W ignore ./hook.py ./data.txt' },
          { type: 'command', command: 'python3 -Xtracemalloc ./hook.py' },
          { type: 'command', command: "python3 -Pc 'a/b'" },
          { type: 'command', command: 'python3 -dc \'print("a/b")\'' },
          { type: 'command', command: 'python3.11 ./hook.py ./data.txt' },
          { type: 'command', command: "python3.11 -c 'a/b'" },
          { type: 'command', command: 'python3.11', args: ['./hook.py', './data.txt'] },
          { type: 'command', command: 'python3.11', args: ['-c', './hook.py'] },
          { type: 'command', command: 'ruby -I lib ./hook.rb' },
          { type: 'command', command: 'ruby -E UTF-8 ./hook.rb' },
          { type: 'command', command: 'ruby -EUTF-8 ./hook.rb ./data.txt' },
          { type: 'command', command: 'ruby', args: ['-EUTF-8', './hook.rb'] },
          { type: 'command', command: 'ruby -Eeuc-jp ./hook.rb' },
          { type: 'command', command: 'ruby -We \'puts "a/b"\'' },
          { type: 'command', command: 'ruby -F ./hook.rb' },
          { type: 'command', command: 'ruby -F, ./hook.rb' },
          { type: 'command', command: "ruby -e 'puts 1/2' ./data.txt" },
          { type: 'command', command: 'perl -Mfeature ./hook.pl' },
          { type: 'command', command: 'perl -de \'print "a/b"\'' },
          { type: 'command', command: 'bash -o pipefail ./hook.sh ./data.txt' },
          { type: 'command', command: 'bash -O extglob ./hook.sh ./data.txt' },
          { type: 'command', command: 'bash +O extglob ./hook.sh' },
          { type: 'command', command: 'bun run ./hook.ts ./data.txt' },
          { type: 'command', command: 'bun', args: ['run', './hook.ts', './data.txt'] },
          { type: 'command', command: 'bun run run ./data.txt' },
          { type: 'command', command: 'deno run --allow-read ./hook.ts ./data.txt' },
          { type: 'command', command: 'deno --env-file ./hook.ts' },
          { type: 'command', command: 'deno run --env-file ./hook.ts' },
          { type: 'command', command: 'deno', args: ['--env-file', './hook.ts'] },
          {
            type: 'command',
            command: 'deno',
            args: ['run', '--config', 'deno.json', './hook.ts', './data.txt']
          }
        ]
      }
    }
    const posixOutput = JSON.parse(
      rewriteAntigravityHooksJsonForHome(
        Buffer.from(JSON.stringify(posixInput)),
        posixConfigWithSpaces,
        'darwin'
      ).toString('utf8')
    )['interp-bundle'].Stop
    const pq = (rel: string) => `'${posixConfigWithSpaces}/${rel}'`
    expect(posixOutput).toEqual([
      { type: 'command', command: `pwsh -Command "& ${pq('hook.ps1')} '$HOOK_ARG'"` },
      { type: 'command', command: 'pwsh -Command "& ./hook.ps1 "$HOOK_ARG' },
      { type: 'command', command: `node --require fs ${pq('hook.cjs')} ./data.txt` },
      {
        type: 'command',
        command: 'node',
        args: ['--require', 'fs', `${posixConfigWithSpaces}/hook.cjs`, './data.txt']
      },
      { type: 'command', command: `node -rpreload ${pq('hook.cjs')}` },
      { type: 'command', command: `python3 -W ignore ${pq('hook.py')} ./data.txt` },
      { type: 'command', command: `python3 -Xtracemalloc ${pq('hook.py')}` },
      { type: 'command', command: "python3 -Pc 'a/b'" },
      { type: 'command', command: 'python3 -dc \'print("a/b")\'' },
      { type: 'command', command: `python3.11 ${pq('hook.py')} ./data.txt` },
      { type: 'command', command: "python3.11 -c 'a/b'" },
      {
        type: 'command',
        command: 'python3.11',
        args: [`${posixConfigWithSpaces}/hook.py`, './data.txt']
      },
      { type: 'command', command: 'python3.11', args: ['-c', './hook.py'] },
      { type: 'command', command: `ruby -I lib ${pq('hook.rb')}` },
      { type: 'command', command: `ruby -E UTF-8 ${pq('hook.rb')}` },
      { type: 'command', command: `ruby -EUTF-8 ${pq('hook.rb')} ./data.txt` },
      { type: 'command', command: 'ruby', args: ['-EUTF-8', `${posixConfigWithSpaces}/hook.rb`] },
      { type: 'command', command: `ruby -Eeuc-jp ${pq('hook.rb')}` },
      { type: 'command', command: 'ruby -We \'puts "a/b"\'' },
      { type: 'command', command: `ruby -F ${pq('hook.rb')}` },
      { type: 'command', command: `ruby -F, ${pq('hook.rb')}` },
      { type: 'command', command: "ruby -e 'puts 1/2' ./data.txt" },
      { type: 'command', command: `perl -Mfeature ${pq('hook.pl')}` },
      { type: 'command', command: 'perl -de \'print "a/b"\'' },
      { type: 'command', command: `bash -o pipefail ${pq('hook.sh')} ./data.txt` },
      { type: 'command', command: `bash -O extglob ${pq('hook.sh')} ./data.txt` },
      { type: 'command', command: `bash +O extglob ${pq('hook.sh')}` },
      { type: 'command', command: `bun run ${pq('hook.ts')} ./data.txt` },
      {
        type: 'command',
        command: 'bun',
        args: ['run', `${posixConfigWithSpaces}/hook.ts`, './data.txt']
      },
      { type: 'command', command: 'bun run run ./data.txt' },
      { type: 'command', command: `deno run --allow-read ${pq('hook.ts')} ./data.txt` },
      { type: 'command', command: `deno --env-file ${pq('hook.ts')}` },
      { type: 'command', command: `deno run --env-file ${pq('hook.ts')}` },
      {
        type: 'command',
        command: 'deno',
        args: ['--env-file', `${posixConfigWithSpaces}/hook.ts`]
      },
      {
        type: 'command',
        command: 'deno',
        args: ['run', '--config', 'deno.json', `${posixConfigWithSpaces}/hook.ts`, './data.txt']
      }
    ])

    const winConfigDir = 'C:\\Users\\Ada Lovelace\\.gemini\\config'
    const winInput = {
      'win-interp-bundle': {
        Stop: [
          { type: 'command', powershell: 'pwsh -Command "& .\\hook.ps1 \'$env:HOOK_ARG\'"' },
          { type: 'command', powershell: "pwsh -Command \"& './my` hook.ps1' '$env:HOOK_ARG'\"" },
          { type: 'command', powershell: 'powershell -Command "& \'./a`ehook.ps1\'"' },
          {
            type: 'command',
            powershell: 'powershell -Command "Write-Host \'`e[31m\'; .\\hook.ps1"'
          },
          { type: 'command', powershell: 'cmd.exe /c ".\\hook.cmd $env:HOOK_ARG"' },
          { type: 'command', command: 'if exist .\\ready .\\hook.cmd' },
          { type: 'command', command: 'if not exist .\\ready node .\\hook.mjs --cfg=.\\a.json' },
          { type: 'command', command: 'if errorlevel 1 .\\hook.cmd' },
          { type: 'command', command: 'if defined FLAG .\\hook.cmd' },
          { type: 'command', command: 'if /i "%A%"=="1" .\\hook.cmd' },
          { type: 'command', command: 'if "%A%" equ "1" .\\hook.cmd' },
          { type: 'command', command: 'if "exist" == .\\foo .\\hook.cmd' },
          { type: 'command', command: 'if "defined" == "1" .\\hook.cmd' },
          { type: 'command', command: 'if "%A%"=="==" .\\hook.cmd' }
        ]
      }
    }
    const winOutput = JSON.parse(
      rewriteAntigravityHooksJsonForHome(
        Buffer.from(JSON.stringify(winInput)),
        winConfigDir,
        'win32'
      ).toString('utf8')
    )['win-interp-bundle'].Stop
    const wp = (rel: string) => `${winConfigDir}\\${rel}`
    expect(winOutput).toEqual([
      {
        type: 'command',
        powershell: `pwsh -Command "& '${wp('hook.ps1')}' '$env:HOOK_ARG'"`
      },
      {
        type: 'command',
        powershell: `pwsh -Command "& '${wp('my hook.ps1')}' '$env:HOOK_ARG'"`
      },
      { type: 'command', powershell: 'powershell -Command "& \'./a`ehook.ps1\'"' },
      {
        type: 'command',
        powershell: `powershell -Command "Write-Host '\`e[31m'; & '${wp('hook.ps1')}'"`
      },
      {
        type: 'command',
        powershell: `cmd.exe /c "\`"${wp('hook.cmd')}\`" $env:HOOK_ARG"`
      },
      { type: 'command', command: `if exist "${wp('ready')}" "${wp('hook.cmd')}"` },
      {
        type: 'command',
        command: `if not exist "${wp('ready')}" node "${wp('hook.mjs')}" --cfg=.\\a.json`
      },
      { type: 'command', command: `if errorlevel 1 "${wp('hook.cmd')}"` },
      { type: 'command', command: `if defined FLAG "${wp('hook.cmd')}"` },
      { type: 'command', command: `if /i "%A%"=="1" "${wp('hook.cmd')}"` },
      { type: 'command', command: `if "%A%" equ "1" "${wp('hook.cmd')}"` },
      { type: 'command', command: `if "exist" == .\\foo "${wp('hook.cmd')}"` },
      { type: 'command', command: `if "defined" == "1" "${wp('hook.cmd')}"` },
      { type: 'command', command: `if "%A%"=="==" "${wp('hook.cmd')}"` }
    ])
  })

  it('returns malformed, non-object, and oversized files untouched and propagates assertCurrent on read/write errors', async () => {
    const configDir = '/tmp/cfg'
    for (const bad of ['{broken', '["array"]', 'null']) {
      const buf = Buffer.from(bad, 'utf8')
      expect(rewriteAntigravityHooksJsonForHome(buf, configDir, 'darwin')).toBe(buf)
    }

    const home = folder()
    const user = folder()
    const userCfg = join(user, '.gemini', 'config')
    mkdirSync(userCfg, { recursive: true })
    const source = join(userCfg, 'hooks.json')
    writeFileSync(source, ' '.repeat(1024 * 1024 + 10))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const stale = new Error('stale launch')
    await expect(
      syncAntigravityUserHooks(home, user, () => {
        throw stale
      })
    ).rejects.toBe(stale)

    writeFileSync(source, '{"my-bundle":{"Stop":[{"type":"command","command":"echo ok"}]}}')
    await expect(
      syncAntigravityUserHooks(home, user, () => {
        throw stale
      })
    ).rejects.toBe(stale)
  })

  it('removes stale hooks.json when the user removes ~/.gemini/config/hooks.json and skips naming homes', async () => {
    const home = folder()
    const namingHome = folder()
    const user = folder()
    const configDir = join(user, '.gemini', 'config')
    mkdirSync(configDir, { recursive: true })
    const source = join(configDir, 'hooks.json')
    writeFileSync(source, '{"my-bundle":{"SessionStart":[{"type":"command","command":"echo hi"}]}}')
    mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
    writeFileSync(
      join(user, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
      '{"refresh_token":"r"}'
    )

    await syncAntigravityUserHooks(home, user)
    expect(existsSync(join(home, 'config', 'hooks.json'))).toBe(true)

    await antigravityAgyNamingAccount(namingHome, join(home, 'antigravity-acp')).prepare!(
      { GEMINI_HOME: namingHome, HOME: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    expect(existsSync(join(namingHome, 'config', 'hooks.json'))).toBe(false)

    rmSync(source)
    await syncAntigravityUserHooks(home, user)
    expect(existsSync(join(home, 'config', 'hooks.json'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'replaces symlinked destination hooks.json and config directory without modifying the outside target',
    async () => {
      const home = folder()
      const user = folder()
      const outsideDir = folder('agy-outside-')
      const outside = join(outsideDir, 'hooks.json')
      writeFileSync(outside, '{"outside":true}')
      const configDir = join(user, '.gemini', 'config')
      mkdirSync(configDir, { recursive: true })
      const raw = '{"my-bundle":{"Stop":[{"type":"command","command":"/bin/true"}]}}'
      writeFileSync(join(configDir, 'hooks.json'), raw)

      symlinkSync(outsideDir, join(home, 'config'))
      await syncAntigravityUserHooks(home, user)
      expect(lstatSync(join(home, 'config')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(home, 'config', 'hooks.json'), 'utf8')).toBe(raw)
      expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')

      rmSync(join(home, 'config', 'hooks.json'))
      symlinkSync(outside, join(home, 'config', 'hooks.json'))
      await syncAntigravityUserHooks(home, user)
      expect(lstatSync(join(home, 'config', 'hooks.json')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(home, 'config', 'hooks.json'), 'utf8')).toBe(raw)
      expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps existing hooks.json and does not fail launch when source hooks.json is unreadable',
    async () => {
      const home = folder()
      const user = folder()
      const configDir = join(user, '.gemini', 'config')
      mkdirSync(configDir, { recursive: true })
      const source = join(configDir, 'hooks.json')
      const initial = '{"my-bundle":{"Stop":[{"type":"command","command":"/bin/true"}]}}'
      writeFileSync(source, initial)
      await syncAntigravityUserHooks(home, user)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      chmodSync(source, 0o000)
      try {
        await expect(syncAntigravityUserHooks(home, user)).resolves.toBeUndefined()
      } finally {
        chmodSync(source, 0o600)
      }
      expect(readFileSync(join(home, 'config', 'hooks.json'), 'utf8')).toBe(initial)
    }
  )
})
