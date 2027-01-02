/** The flag Orca writes right before the prompt, for each mode that passes it as a flag value. */
export const AGENT_PROMPT_FLAGS = {
  'flag-prompt': '--prompt',
  'flag-prompt-interactive': '--prompt-interactive',
  'flag-interactive': '-i'
} as const
