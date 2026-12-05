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
      'Shows name, service, allowed hosts, how the key is attached and whether programs may use it through `orca keys run`.',
      'Call an API with `orca http --key <name>` instead of asking the user for a key.'
    ],
    examples: ['orca keys list --json']
  },
  {
    path: ['keys', 'run'],
    summary: 'Run a program that calls an API through Orca with saved keys it never sees',
    usage: 'orca keys run --key <name> [--key <name>]... -- <command> [args...]',
    allowedFlags: [...GLOBAL_FLAGS, 'key'],
    repeatableFlags: ['key'],
    notes: [
      'Only keys the user allowed for programs. Per key, <ENV> holds a placeholder and <ENV>_BASE_URL a local Orca address (see `orca keys list` for the env name).',
      'Point the program at <ENV>_BASE_URL and send the placeholder as the key; Orca puts the real key in and sends the request on to the API.',
      "Each request counts toward the key's daily limit; past it, requests get 429 daily_limit_reached until midnight.",
      "The address works until the program exits, and for 12 hours at most. The command's exit code is passed through. Prefer `orca http --key` for single API calls."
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
