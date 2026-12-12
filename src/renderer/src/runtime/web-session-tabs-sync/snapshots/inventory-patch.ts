let applying = false

export function applyingSessionTabInventory(): boolean {
  return applying
}

export function applySessionTabInventory(apply: () => void): void {
  const previous = applying
  applying = true
  try {
    apply()
  } finally {
    applying = previous
  }
}
