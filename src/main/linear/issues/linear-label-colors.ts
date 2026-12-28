import {
  normalizeGitHubLabelColor,
  setGitHubLabelColor
} from '#shared/github/work-items/label-colors'

export function linearLabelColors(
  labels: readonly { name: string; color?: string | null }[]
): Record<string, string> | undefined {
  const colors: Record<string, string> = {}
  for (const label of labels) {
    const color = normalizeGitHubLabelColor(label.color)
    if (color) {
      setGitHubLabelColor(colors, label.name, color)
    }
  }
  return Object.keys(colors).length > 0 ? colors : undefined
}
