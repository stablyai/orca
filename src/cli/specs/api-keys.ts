import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

/** Orca's shared API keys: list them, call an API with one, or run a program with some in its env. */
export const API_KEY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['keys', 'list'],
    summary: "List the API keys in Orca's key list that agents may use (never a value)",
    usage: 'orca keys list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Shows name, service, allowed hosts, how the key is attached and whether it may go into an environment.',
      'Call an API with `orca http --key <name>` instead of asking the user for a key.'
    ],
    examples: ['orca keys list --json']
  },
  {
    path: ['keys', 'run'],
    summary: 'Run a program with some API keys in its environment only, after the user allows it',
    usage: 'orca keys run --key <name> [--key <name>]... -- <command> [args...]',
    allowedFlags: [...GLOBAL_FLAGS, 'key'],
    repeatableFlags: ['key'],
    notes: [
      'Only keys the user allowed into environments. Each key is set under its env var name (see `orca keys list`).',
      'The program can read and print the key; Orca replaces it with [redacted] in what the program writes to stdout and stderr. Prefer `orca http --key` for single API calls.',
      "The command's exit code is passed through."
    ],
    examples: ['orca keys run --key KALODATA_API_KEY -- python3 fetch_report.py']
  },
  {
    path: ['http'],
    summary: 'Call an API with a saved key that Orca attaches; the key never reaches you',
    usage:
      "orca http --key <name> [--method <M>] [--header 'K: V']... [--data-stdin | --data-file <path>] [--output <file>] <url> [--json]",
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'key',
      'method',
      'header',
      'data-stdin',
      'data-file',
      'output',
      'url'
    ],
    repeatableFlags: ['header'],
    booleanFlags: ['data-stdin'],
    positionalArgs: ['url'],
    notes: [
      "https only, and only to the key's allowed hosts. Redirects are returned, not followed.",
      "Don't set the key's own header or query parameter; Orca adds it. Any copy of the key in the answer reads [redacted].",
      'Only the methods the key allows (`allowedMethods` in `orca keys list`); any other returns method_not_allowed before anyone is asked.',
      'Status is ok (with the API status, headers and body), or denied, no_key, host_not_allowed, method_not_allowed, invalid_request, too_large, timeout or failed.'
    ],
    examples: [
      'orca http --key KALODATA_API_KEY https://api.kalodata.com/v1/me --json',
      "echo '{\"q\":1}' | orca http --key KALODATA_API_KEY --method POST --header 'Content-Type: application/json' --data-stdin https://api.kalodata.com/v1/search --json"
    ]
  }
]
