import { create } from 'zustand'

const choices = ['working', 'needsInput', 'unread', 'failed', 'idle'] as const
export type ActivityChoice = (typeof choices)[number]
const key = 'orca.projects.agentActivity.v1'

function loadChoices(): readonly ActivityChoice[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) {
      return choices.filter((choice) => saved.includes(choice))
    }
  } catch {
    // Storage may be unavailable in a web client.
  }
  return []
}

// Like the sidebar collapse state, this narrows the view, never agent delivery or notifications.
export const useAgentActivityFilter = create<readonly ActivityChoice[]>(loadChoices)

export function setAgentActivityFilter(next: readonly ActivityChoice[]): void {
  useAgentActivityFilter.setState(next, true)
  try {
    if (next.length) {
      localStorage.setItem(key, JSON.stringify(next))
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // Continue to support filtering for the lifetime of this window.
  }
}
