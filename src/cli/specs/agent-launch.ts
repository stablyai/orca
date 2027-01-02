import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const AGENT_LAUNCH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'launch'],
    summary: 'Start an agent in an existing workspace, as a chat or a terminal',
    rootHelp: {
      section: 'Agents',
      summary: 'Start an agent in a worktree, as a chat or terminal per your settings'
    },
    usage:
      'orca agent launch --agent <id> [--worktree <selector>] [--prompt <text>] [--model <id>] [--effort <level>] [--surface chat|terminal] [--focus] [--retry-launch <operationId>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'agent',
      'worktree',
      'prompt',
      'model',
      'effort',
      'surface',
      'focus',
      'retry-launch'
    ],
    notes: [
      'Starts the agent the way a new agent tab does: as a chat when your Chat | CLI choice for the agent is Chat and the agent and host support it, otherwise as a terminal. The result says which (`outcome.kind`) and why (`receipt.detail`).',
      '--surface chat|terminal picks for this launch instead of your setting. --surface terminal always runs the agent CLI; --surface chat is refused when Orca can establish before starting anything that this agent cannot open as a chat there. If support cannot be checked, the launch can fall back to a terminal. If chat becomes unavailable after creating a workspace, Orca keeps the workspace, setup and default tabs, then opens a terminal; the receipt explains the fallback.',
      '--worktree defaults to the native folder workspace or worktree containing the current directory. For a new checkout with its agent, use `orca worktree create --agent`.',
      '--model takes a provider model id (OMP also takes its model roles and selectors) and --effort a reasoning effort for that model; --effort requires --model. Pi takes a `provider/id` model and maps --effort to `--thinking` (off, minimal, low, medium, high, xhigh, max). DeepSeek Harness (dsh) takes a listed model id, `provider/model`, or bare model id and optional --effort in Chat mode only (switch dsh to Chat mode or pass --surface chat). OpenCode 2 (opencode2) takes a `provider/model` id and optional --effort in Chat mode only (switch opencode2 to Chat mode or pass --surface chat); other supported agents apply them to either surface.',
      'The tab opens without switching focus; pass --focus to switch to it.',
      'If the launch reply is lost, re-issue the same command from the same directory on the same host with --retry-launch <operationId> from the error. Never retry as a fresh launch; older hosts require inspecting the workspace first.',
      'Custom CLI agents from Settings → Agents can be passed to --agent by id or unique name. They launch in a terminal with their configured command, arguments, and environment; --surface chat, --model/--effort, and --retry-launch are refused for them.',
      'Custom ACP agents from Settings → Agents can be passed to --agent by id or unique name (with or without --surface chat). They open a native chat session and accept --prompt, --model, --effort, and --focus; --surface terminal and --retry-launch are refused for them.'
    ],
    examples: [
      'orca agent launch --agent codex --json',
      'orca agent launch --agent codex --model gpt-6-astra --effort high --prompt "Write the design doc" --json',
      'orca agent launch --agent claude --worktree path:/projects/myapp --focus',
      'orca agent launch --agent "Team Wrapper" --worktree active --prompt "fix bug" --json'
    ]
  },
  {
    path: ['agent', 'installed'],
    summary: 'List the agent CLIs installed on this host, with the IDs --agent takes',
    rootHelp: {
      section: 'Agents',
      summary: 'List agent CLIs installed on this host, with their --agent IDs'
    },
    usage: 'orca agent installed [--worktree <selector>] [--supports chat|bot] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'supports'],
    notes: [
      "Lists the agents Orca detects on the host that can start: ones turned off in Settings → Agents are left out, and ones set up there with a custom command are included. Each built-in `id` is what `orca agent launch --agent` and `orca worktree create --agent` take; custom CLI and custom ACP `id`s work with `orca agent launch --agent`. `default` marks the user's default agent.",
      'Use --supports chat for native chat agents or --supports bot for agents that can run a bot. Both exclude terminal-only agents.',
      'In JSON, capabilities.chat and capabilities.bot describe those filters. modelSelection means the agent supports --model at launch. modelListing means `orca agent models --agent <id>` can query it. These describe support in this CLI, without checking host versions, sign-in or live models. Agents unknown to this CLI omit capabilities.',
      'This lists installed agent CLIs, not running agents; use `orca agent list` for those.',
      '--worktree checks where that workspace runs agents, such as its SSH host or WSL distro. A stopped WSL distro is not started to check.'
    ],
    examples: [
      'orca agent installed --json',
      'orca agent installed --supports bot --worktree active'
    ]
  },
  {
    path: ['agent', 'models'],
    summary: 'List the provider model IDs installed agents can use at launch',
    rootHelp: {
      section: 'Agents',
      summary: 'List provider model IDs installed agents accept with --model'
    },
    usage: 'orca agent models [--agent <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'agent', 'worktree'],
    notes: [
      'Omit --agent to list models across every installed agent that supports model listing, grouped by agent. Pass --agent <id> to query one agent (find IDs with `orca agent installed`).',
      '--agent also takes a custom ACP agent by ID or unique name, for workspaces on the connected Orca host; not over SSH, in WSL or on another server. Without --agent, custom ACP agents are left out.',
      'Use a listed model ID with --model in `orca agent launch` or bot setup, and for built-in agents also in `orca orchestration worker-start`. A custom ACP worker in `orca orchestration worker-start` takes the custom ACP agent ID (not display name), uses its configured chat settings, and refuses --model and --effort.',
      'Pass --worktree to read the catalog where that workspace runs agents. An Orca terminal uses its caller workspace by default. Other shells and explicitly selected remote servers use the connected host catalog.',
      'On the first query, Orca waits for the provider to list models. Some providers open a temporary discovery session. With --agent, JSON includes result.models[].id, the catalog origin and its timestamp; without --agent, JSON returns an array of `{ agent, models }` entries.'
    ],
    examples: [
      'orca agent models',
      'orca agent models --agent antigravity --json',
      'orca agent models --agent pi --worktree current'
    ]
  }
]
