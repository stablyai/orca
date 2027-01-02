/** The flag Orca writes right before the prompt, for each mode that passes it as a flag value. */
export const AGENT_PROMPT_FLAGS = {
  'flag-prompt': '--prompt',
  'flag-prompt-interactive': '--prompt-interactive',
  'flag-interactive': '-i'
} as const

export type FlagPromptDashForm = 'joined' | 'leading-space'

/** Flag and prompt tokens for a flag-delivered prompt; only dash-leading prompts change form. */
export function promptFlagArgs(
  flag: string,
  prompt: string,
  dashForm: FlagPromptDashForm = 'joined'
): [string] | [string, string] {
  if (!prompt.startsWith('-')) {
    return [flag, prompt]
  }
  return dashForm === 'leading-space' ? [flag, ` ${prompt}`] : [`${flag}=${prompt}`]
}
