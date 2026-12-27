import { useState } from 'react'

/** Legacy section expansion: opens once when the current model is legacy, then follows the user. */
export function useLegacyModelsExpanded(
  currentIsLegacy: boolean
): [boolean, () => void, () => void, () => void] {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [wasLegacy, setWasLegacy] = useState(currentIsLegacy)
  // Why during render: a late catalog or search pick can make the current model legacy after opening.
  if (currentIsLegacy && (expanded === null || !wasLegacy)) {
    setExpanded(true)
  }
  if (wasLegacy !== currentIsLegacy) {
    setWasLegacy(currentIsLegacy)
  }
  return [
    expanded ?? currentIsLegacy,
    () => setExpanded((shown) => !(shown ?? currentIsLegacy)),
    // For lists that stay mounted while closed: each opening starts over.
    () => setExpanded(null),
    () => setExpanded(true)
  ]
}
