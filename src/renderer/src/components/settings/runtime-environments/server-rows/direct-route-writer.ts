export function createDirectRouteWriter(
  readSavedIds: () => Promise<string[]>,
  saveIds: (ids: string[]) => Promise<void>
): (environmentId: string, direct: boolean) => Promise<void> {
  let pendingWrite = Promise.resolve()
  return (environmentId, direct) => {
    const write = pendingWrite.then(async () => {
      // A concurrent settings update can suppress publication of an acknowledged save.
      const ids = new Set(await readSavedIds())
      if (direct) {
        ids.add(environmentId)
      } else {
        ids.delete(environmentId)
      }
      await saveIds([...ids])
    })
    pendingWrite = write.catch(() => {})
    return write
  }
}
