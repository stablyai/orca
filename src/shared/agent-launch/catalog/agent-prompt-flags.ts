/** The flag Orca writes right before the prompt, for each mode that passes it as a flag value. */
export const AGENT_PROMPT_FLAGS = {
  'flag-prompt': '--prompt',
  'flag-prompt-interactive': '--prompt-interactive',
  'flag-interactive': '-i'
} as const

/** `--prompt` and its text. OpenCode and MiMo read a separate value that starts with `-` as more options. */
export function flagPromptArgs(prompt: string): string[] {
  const flag = AGENT_PROMPT_FLAGS['flag-prompt']
  return prompt.startsWith('-') ? [`${flag}=${prompt}`] : [flag, prompt]
}
