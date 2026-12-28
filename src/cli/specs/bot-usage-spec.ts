import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_USAGE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'usage'],
  summary: 'Read cached token usage and API-equivalent cost by bot, chat and worker on one host',
  usage: 'orca bot usage [--bot <name>] --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'from', 'to'],
  notes: [
    "Dates select inclusive persisted calendar-day buckets, matching Stats & Usage. Their historical timezone is unverified; the host timezone is shown separately. --bot selects a bot; on the local host only, a bot's own chat can omit it.",
    'Reads existing Claude and Codex aggregates only. Never enables tracking, scans transcripts, runs inference or refreshes credentials.',
    'Use --environment to query another host. Native sessions only: SSH, WSL and paired workers are excluded; hosts are never combined. Copied transcript histories on different hosts must not be summed.',
    'Costs are local API-equivalent estimates, not actual bills or subscription quota. Unknown and partial coverage remain explicit. Reasoning is a subset of output; cache reads/writes are separate from fresh input.',
    'Old aggregates lack session identity until the next normal Stats & Usage scan. Unmatched host usage includes other bots and non-bot sessions and is excluded from the bot total.'
  ]
}
