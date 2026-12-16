// A probe may wait for selection, never for hydration (which itself runs a probe).
export let shellSelectionGeneration = 0
let pending: Promise<boolean> | undefined
let supersede: (() => void) | undefined
let retry: (() => Promise<boolean>) | undefined

export function publishShellConfiguration(select: () => Promise<boolean>): Promise<boolean> {
  shellSelectionGeneration++
  supersede?.()
  retry = undefined
  const changed = Promise.withResolvers<boolean>()
  supersede = () => changed.resolve(true)
  const current = Promise.race([select(), changed.promise]).then((ok) => {
    if (pending === current) {
      pending = undefined
      supersede = undefined
      if (!ok) {
        retry = () => publishShellConfiguration(select)
      }
    }
    return ok
  })
  pending = current
  return current
}

export function pendingShellConfiguration(): Promise<boolean> | undefined {
  return pending ?? retry?.()
}
