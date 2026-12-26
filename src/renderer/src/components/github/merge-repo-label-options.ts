import type { GitHubLabelEntry } from '../../../../shared/github/work-items/label-colors'
import type { PickerOption } from './PRFilterPickers'

/** One option per label name across repos. GitHub matches `label:` case-insensitively, so casing never splits one. */
export function mergeRepoLabelOptions(
  labelsByRepo: readonly (readonly GitHubLabelEntry[])[],
  selectedLabels: readonly string[]
): PickerOption[] {
  const selectedByName = new Map(selectedLabels.map((label) => [label.toLowerCase(), label]))
  const options = new Map<string, PickerOption>()
  for (const labels of labelsByRepo) {
    for (const { name, color } of labels) {
      const id = name.toLowerCase()
      const existing = options.get(id)
      if (existing) {
        existing.color ??= color
      } else {
        // Key options by the query's casing so the picker's selection matches them.
        options.set(id, { key: selectedByName.get(id) ?? name, primary: name, color })
      }
    }
  }
  const merged = [...options.values()]
  return labelsByRepo.length > 1
    ? merged.sort((a, b) => a.primary.localeCompare(b.primary))
    : merged
}
