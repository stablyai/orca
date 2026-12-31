import { isTuiAgent } from './tui-agent-config'
import type { TuiAgent } from './tui-agent'

export type WorktreeLaunchProfile = { name: string; agent: TuiAgent; prompt: string }

export function isWorktreeLaunchProfiles(value: unknown): value is WorktreeLaunchProfile[] {
  if (!Array.isArray(value) || value.length > 20) {
    return false
  }
  const names = new Set<string>()
  return value.every((profile: unknown) => {
    if (
      typeof profile !== 'object' ||
      profile === null ||
      !('name' in profile) ||
      !('agent' in profile) ||
      !('prompt' in profile)
    ) {
      return false
    }
    const { name, agent, prompt } = profile
    if (
      typeof name !== 'string' ||
      name !== name.trim() ||
      name.length === 0 ||
      name.length > 80 ||
      names.has(name) ||
      typeof agent !== 'string' ||
      !isTuiAgent(agent) ||
      typeof prompt !== 'string' ||
      prompt.trim() === '' ||
      prompt.length > 8_000
    ) {
      return false
    }
    names.add(name)
    return true
  })
}
