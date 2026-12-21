import { describe, expect, it } from 'vitest'
import { buildRunCommands, parseRunConfiguration, parseScriptArguments } from './run-configuration'

describe('run configuration command round trips', () => {
  it('passes quoted values as single arguments to the native launcher', () => {
    expect(parseScriptArguments('--name "A B"  ""')).toEqual(['--name', 'A B', ''])
    expect(parseScriptArguments('a && b')).toBeNull()
  })

  it('keeps a quoted script and arguments identical for run and debug', () => {
    const config = { runtime: 'node', program: 'test 앱/index.mjs', args: '--name "A B"' } as const
    const commands = buildRunCommands(config)
    expect(commands).toEqual({
      run: 'node "test 앱/index.mjs" --name "A B"',
      debug: 'node inspect --port=0 "test 앱/index.mjs" --name "A B"'
    })
    expect(parseRunConfiguration(commands!.run)?.config).toEqual(config)
  })

  it('quotes PowerShell splats without changing quoted arguments', () => {
    const commands = buildRunCommands({
      runtime: 'node',
      program: 'app.js',
      args: '@hello "a @b" "@c"'
    })
    expect(commands?.run).toBe('node app.js "@hello" "a @b" "@c"')
    expect(parseScriptArguments(parseRunConfiguration(commands!.run)!.config.args)).toEqual([
      '@hello',
      'a @b',
      '@c'
    ])
  })

  it('retains the Python interpreter and a Windows path', () => {
    const config = { runtime: 'python', program: 'C:\\my app\\main.py', args: '42' } as const
    expect(parseRunConfiguration('python "C:\\my app\\main.py" 42')?.config).toEqual(config)
    expect(buildRunCommands(config)?.debug).toBe('python -m pdb "C:\\my app\\main.py" 42')
  })

  it('does not reinterpret compound shell commands, flags or unsafe paths', () => {
    for (const command of [
      'node app.js && echo hi',
      'node --eval x.js',
      'node app.js\necho hi',
      'python3 "$(pwd)/app.py"',
      'python3 main.py > out',
      'node app.js "unterminated'
    ]) {
      expect(parseRunConfiguration(command)).toBeNull()
    }
    expect(buildRunCommands({ runtime: 'node', program: 'x";echo bad;".js', args: '' })).toBeNull()
  })
})
