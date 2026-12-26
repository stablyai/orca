import { describe, expect, it } from 'vitest'
import {
  isStepCodeHelpOutput,
  parseAgentIdentityOverrideCommand,
  resolveWrapperProbePrefixArgs
} from './agent-executable-identity'

const STEP_CODE_HELP = `\u001b[1mstep\u001b[22m - AI coding assistant with read, bash, edit, write tools

Usage:
  step [options] [--] [@files...] [messages...]

Commands:
  step auth <command>            Print credentials or check provider readiness
  step login                     Sign in with the Step account (OAuth)

Configuration:
  ~/.stepcode/config.toml        Settings: models, compaction, permissions, search, MCP servers

Options:
  --provider <name>              Provider name (default: step)
`

const SMALLSTEP_HELP = `NAME
  step -- plumbing for distributed systems

USAGE
  step <command> [arguments]

COMMANDS
  ca       initialize and manage a certificate authority
  crypto   useful cryptographic plumbing
`

const GENERIC_PI_HELP = `pi - AI coding assistant with read, bash, edit, write tools

Usage:
  pi [options] [--] [@files...] [messages...]

Options:
  --provider <name>              Provider name (default: google)
`

describe('isStepCodeHelpOutput', () => {
  it('accepts Step Code help output and rejects Smallstep and generic Pi help output', () => {
    expect(isStepCodeHelpOutput(STEP_CODE_HELP)).toBe(true)
    expect(isStepCodeHelpOutput(SMALLSTEP_HELP)).toBe(false)
    expect(isStepCodeHelpOutput(GENERIC_PI_HELP)).toBe(false)
    expect(isStepCodeHelpOutput('')).toBe(false)
  })
})

describe('parseAgentIdentityOverrideCommand', () => {
  it('parses quoted paths, Windows PowerShell call operators, env assignments, and args before --', () => {
    expect(
      parseAgentIdentityOverrideCommand('"/opt/Step Code/step" --model step-5 -- prompt', 'darwin')
    ).toEqual({
      command: '/opt/Step Code/step',
      prefixArgs: ['--model', 'step-5']
    })

    expect(
      parseAgentIdentityOverrideCommand('& "C:\\Program Files\\Step Code\\step.exe"', 'win32')
    ).toEqual({
      command: 'C:\\Program Files\\Step Code\\step.exe',
      prefixArgs: []
    })

    expect(
      parseAgentIdentityOverrideCommand('STEP_CODING_AGENT_DIR=/tmp/s /custom/step', 'linux')
    ).toEqual({
      command: '/custom/step',
      prefixArgs: [],
      env: { STEP_CODING_AGENT_DIR: '/tmp/s' }
    })
  })

  it('rejects control characters and unquoted shell syntax', () => {
    expect(parseAgentIdentityOverrideCommand('step; id', 'linux')).toBeNull()
    expect(parseAgentIdentityOverrideCommand('step\n--help', 'linux')).toBeNull()
    expect(parseAgentIdentityOverrideCommand('   ', 'darwin')).toBeNull()
  })

  it('preserves shell tilde-expansion provenance for quoted and unquoted paths', () => {
    expect(parseAgentIdentityOverrideCommand('~/bin/step', 'linux')).toEqual({
      command: '~/bin/step',
      prefixArgs: [],
      homeExpansion: { command: true, prefixArgs: [] }
    })
    expect(parseAgentIdentityOverrideCommand("'~/bin/step'", 'linux')).toEqual({
      command: '~/bin/step',
      prefixArgs: [],
      homeExpansion: { command: false, prefixArgs: [] }
    })
    expect(parseAgentIdentityOverrideCommand("node -- '~/step.mjs'", 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['--', '~/step.mjs'],
      homeExpansion: { command: false, prefixArgs: [false, false] }
    })
    expect(parseAgentIdentityOverrideCommand('node -- ~/step.mjs', 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['--', '~/step.mjs'],
      homeExpansion: { command: false, prefixArgs: [false, true] }
    })
    expect(parseAgentIdentityOverrideCommand('node -- \\~/step.mjs', 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['--', '~/step.mjs'],
      homeExpansion: { command: false, prefixArgs: [false, false] }
    })
    expect(parseAgentIdentityOverrideCommand('node -- ~"/step.mjs"', 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['--', '~/step.mjs'],
      homeExpansion: { command: false, prefixArgs: [false, false] }
    })
    expect(parseAgentIdentityOverrideCommand("node -- ~/'step.mjs'", 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['--', '~/step.mjs'],
      homeExpansion: { command: false, prefixArgs: [false, true] }
    })
  })

  it('allows safe script wrapper options while rejecting shells, eval flags, and plain agent flags', () => {
    expect(resolveWrapperProbePrefixArgs('node', ['/opt/step-code/dist/step.js'])).toEqual([
      '/opt/step-code/dist/step.js'
    ])
    expect(
      resolveWrapperProbePrefixArgs('node', [
        '--no-warnings',
        '/opt/step-code/dist/step.js',
        '--model',
        'step-5'
      ])
    ).toEqual(['--no-warnings', '/opt/step-code/dist/step.js'])
    expect(resolveWrapperProbePrefixArgs('bun', ['run', '/opt/step-code/step.ts'])).toEqual([
      'run',
      '/opt/step-code/step.ts'
    ])
    expect(
      resolveWrapperProbePrefixArgs('env', [
        'FOO=bar',
        'node',
        '--no-warnings',
        '/opt/step-code/dist/step.js'
      ])
    ).toEqual(['FOO=bar', 'node', '--no-warnings', '/opt/step-code/dist/step.js'])

    expect(resolveWrapperProbePrefixArgs('step', ['--model', 'step-5'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('node', ['-e', 'process.exit(0)'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('node', ['-pe', '1', 'step.js'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('sh', ['-lc', 'step'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('env', ['FOO=bar', 'sh', '-lc', 'step'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('env', ['-S', 'sh -lc step'])).toBeNull()
  })

  it('preserves runtime -- before script targets while stripping agent -- prompt arguments', () => {
    expect(parseAgentIdentityOverrideCommand('node step.js', 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['step.js']
    })
    expect(
      parseAgentIdentityOverrideCommand('node -- /opt/step-code/dist/step.js', 'linux')
    ).toEqual({
      command: 'node',
      prefixArgs: ['--', '/opt/step-code/dist/step.js']
    })
    expect(parseAgentIdentityOverrideCommand('node step.js -- hello', 'linux')).toEqual({
      command: 'node',
      prefixArgs: ['step.js']
    })
    expect(
      parseAgentIdentityOverrideCommand(
        'node --no-warnings -- /opt/step-code/dist/step.js -- hello',
        'linux'
      )
    ).toEqual({
      command: 'node',
      prefixArgs: ['--no-warnings', '--', '/opt/step-code/dist/step.js']
    })
    expect(
      parseAgentIdentityOverrideCommand(
        'env FOO=bar node -- /opt/step-code/dist/step.js -- hello',
        'linux'
      )
    ).toEqual({
      command: 'env',
      prefixArgs: ['FOO=bar', 'node', '--', '/opt/step-code/dist/step.js']
    })

    expect(
      resolveWrapperProbePrefixArgs('node', ['--', '/opt/step-code/dist/step.js', '--', 'hello'])
    ).toEqual(['--', '/opt/step-code/dist/step.js'])
    expect(resolveWrapperProbePrefixArgs('node', ['--'])).toBeNull()
    expect(resolveWrapperProbePrefixArgs('node', ['--', '--'])).toBeNull()

    const inlineEval = parseAgentIdentityOverrideCommand(
      'node -e "console.log(1)" -- step.js',
      'linux'
    )
    expect(
      inlineEval ? resolveWrapperProbePrefixArgs(inlineEval.command, inlineEval.prefixArgs) : null
    ).toBeNull()
    const nestedShell = parseAgentIdentityOverrideCommand('env FOO=bar sh -lc step', 'linux')
    expect(
      nestedShell
        ? resolveWrapperProbePrefixArgs(nestedShell.command, nestedShell.prefixArgs)
        : null
    ).toBeNull()
  })
})
