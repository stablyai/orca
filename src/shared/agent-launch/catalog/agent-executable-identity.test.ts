import { describe, expect, it } from 'vitest'
import {
  canProbeOverrideWithPrefixArgs,
  isStepCodeHelpOutput,
  parseAgentIdentityOverrideCommand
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

  it('allows wrapper script probing while blocking inline eval flags and plain CLI flags', () => {
    expect(canProbeOverrideWithPrefixArgs(['/opt/step-code/dist/step.js'])).toBe(true)
    expect(canProbeOverrideWithPrefixArgs(['--model', 'step-5'])).toBe(false)
    expect(canProbeOverrideWithPrefixArgs(['step.js', '-e', 'process.exit(0)'])).toBe(false)
  })
})
