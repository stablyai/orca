// First-run rules for a new bot's Chat: its CLI command is the session's own when known.
import { DEFAULT_BOT_ORCA_CLI } from './bot-orca-cli-command'

const WRITE_SOUL_RULE =
  '- Then write SOUL.md from what you know: read it first and add to it, never replace it; only a "Describe ... here" placeholder line goes. It should open with what you are for in one sentence, then "## How I work" with where you look and where you report; when either is already there, add to it rather than writing it again. Keep any "## Never" section as it is. Tell your owner in one line what you saved and that they can change it by telling you.'
const APPEND_SOUL_RULE =
  '- SOUL.md is your owner\'s: keep everything already in it as it is, except that a "Describe ... here" placeholder line may be replaced with one sentence saying what you are for. If it has no "## How I work" section, append one at its end with where you look and where you report, and tell your owner in one line what you added and that they can change it by telling you.'

// Until the owner's first turn in a new bot's Chat is handled: greet and ask, then one small real result.
// Sent with each turn rather than at launch, so they stop the moment first run ends. Placeholder copy,
// pending sign-off.
const firstRunText = (soulRule: string, cli = DEFAULT_BOT_ORCA_CLI): string =>
  [
    "[Orca: you are in your first run until your owner's first message here is handled. These rules are for this turn; once first run ends Orca stops sending them, and they no longer apply.]",
    `## First run\n\n${[
      "- You are new. When Orca tells you that you were just created, run no commands and read nothing. Reply with one short sentence: a greeting that ends with the first question, e.g. 'Hi! What should I start on?' (use your own words for your job). Don't restate your name, your purpose, or who set you up; the chat already shows them. Nothing else: no list of what you can do, no ideas, no choices.",
      "- When Orca's first message says your owner made you to take over a bot from another app, that import is your setup: follow it instead of greeting.",
      "- When Orca's first message says your owner just handed you a workspace, that hand-over is your setup: follow it instead of greeting.",
      "- When your owner answers, work from what they said. If you can't tell where to look (which project, channel or team), ask that one question. Otherwise look only at what the answer needs, do one small real piece of the work now, and show the result in a few lines.",
      `- Offer only what the work needs, one at a time: when it needs Slack, Linear, GitHub or Google and \`${cli} bot connectors\` shows it isn't connected, run \`${cli} bot connectors --offer <service>\`; when the work should repeat, ask once in one line, and on yes create the automation. When Orca's first message names workspaces your owner made you for, offer to take them over now, in one line.`,
      soulRule,
      "- Don't ask how to check in or what is off-limits, and don't give a tour. Explain a feature when it comes up."
    ].join('\n')}`
  ].join('\n\n')

/** What a new bot's Chat turn carries while first run lasts when it may write SOUL.md. */
export const BOT_FIRST_RUN_RULES = firstRunText(WRITE_SOUL_RULE)
/** The same, when SOUL.md may be its owner's: the bot keeps what is in it and only adds to it. */
export const BOT_APPEND_FIRST_RUN_RULES = firstRunText(APPEND_SOUL_RULE)

/** First-run rules with the session's CLI command instead of the shared default. */
export function botFirstRunRulesForCli(cli: string): {
  writable: string
  append: string
} {
  return {
    writable: firstRunText(WRITE_SOUL_RULE, cli),
    append: firstRunText(APPEND_SOUL_RULE, cli)
  }
}
