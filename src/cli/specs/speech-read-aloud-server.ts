import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

/** Read aloud's voice server; set where a host has no Settings window. */
export const SPEECH_READ_ALOUD_SERVER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['speech', 'read-aloud-server', 'status'],
    summary: 'Show the voice server this host uses to read replies aloud',
    usage: 'orca speech read-aloud-server status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech read-aloud-server status --json']
  },
  {
    path: ['speech', 'read-aloud-server', 'set'],
    summary: 'Set the OpenAI-compatible voice server this host uses to read replies aloud',
    usage:
      'orca speech read-aloud-server set --base-url <url> --model <model> --voice <voice> [--key-stdin] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'base-url', 'model', 'voice', 'key-stdin'],
    booleanFlags: ['key-stdin'],
    notes: [
      'For hosts with no Settings window, such as `orca serve`: the same as Settings > Voice > Read aloud.',
      'The host asks <base-url>/audio/speech to say a short test phrase as mp3 before saving; a local server such as Kokoro needs no key.',
      'An error or non-mp3 audio is refused. A server that does not answer is saved, with a warning.',
      'Phones paired to this host read replies aloud with it.',
      'The server is saved once per OS user (~/.orca), sealed by the app that saves it; another Orca app on this computer may see it but be unable to use it.',
      'With --key-stdin the key is read from stdin so it never lands in shell history.',
      'Leaving out --key-stdin keeps a saved key while the base URL reaches the same server.'
    ],
    examples: [
      'orca speech read-aloud-server set --base-url http://studio:8880/v1 --model kokoro --voice af_heart',
      'printf %s "$OPENAI_API_KEY" | orca speech read-aloud-server set --base-url https://api.openai.com/v1 --model gpt-4o-mini-tts --voice alloy --key-stdin',
      '$env:OPENAI_API_KEY | orca speech read-aloud-server set --base-url https://api.openai.com/v1 --model gpt-4o-mini-tts --voice alloy --key-stdin'
    ]
  },
  {
    path: ['speech', 'read-aloud-server', 'clear'],
    summary: 'Remove the voice server this host uses to read replies aloud',
    usage: 'orca speech read-aloud-server clear [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The server is saved once per OS user (~/.orca), so this also removes it for other Orca apps on this computer.',
      'Phones then read replies aloud with their own voice, where they have one.'
    ],
    examples: ['orca speech read-aloud-server clear']
  }
]
